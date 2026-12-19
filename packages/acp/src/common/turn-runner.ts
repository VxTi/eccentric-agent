import { RequestError } from '@agentclientprotocol/sdk';
import {
  AgentEvents,
  type ContextUsageEvent,
  type AgentMessageEvent,
  type Session,
  type SubagentState,
  type ToolSelectionOption,
  emitEvent,
  EventName,
  eventOn,
  type UserInputRequestEvent,
} from '@eccentric-agent/core';
import { type Message } from '@eccentric-agent/utils';
import { isNonEmptyArray } from '@vxti/typed';
import { type PromptContent } from './content-blocks';
import {
  executeAgentCommand,
  isAdvertisedCommand,
  parseSlashCommand,
} from './commands';
import {
  answerInputRequest,
  type InputRequestClient,
  type PermissionPayloadBuilder,
} from './input-requests';
import { logSession } from '../logger';
import {
  createSubagentForwarder,
  type ChildSessionRegistry,
} from './subagents';
import { AcpStopReason, type ElicitationCapability } from './types';
import {
  type ForwardMessageState,
  forwardCompactionStatus,
  forwardMessage,
  forwardReasoning,
  removeOpenPlans,
  type SessionStateSnapshot,
  type UpdateSink,
} from './update-sink';

/** How long an aborted turn waits for its announced sub-agents to report
 *  their terminal state before the turn's listeners detach. */
const SUBAGENT_SETTLE_TIMEOUT_MS = 5_000;

/** What a completed turn reports to its adapter: the stop reason and, for a
 *  failed turn, the JSON-RPC error to surface. v2 reports the outcome as the
 *  turn's idle snapshot; a version whose prompt request completes with the
 *  turn resolves it with the stop reason and rejects with the error (v1 has
 *  no `error` stop reason). */
export interface TurnOutcome {
  stopReason: AcpStopReason;
  error?: { code: number; message: string };
}

/** Everything the turn runner needs beyond the session. */
export interface TurnRunnerOptions {
  /** The prompt's content, as the adapter validated it. */
  prompt: PromptContent;
  /** The message id the prompt's user message is reported under. */
  promptMessageId: string;
  sink: UpdateSink;
  /** The client channel the input requests go out on. */
  client: InputRequestClient;
  elicitationCapability?: ElicitationCapability;
  /** The connection-lifetime child-session registry the turn's sub-agent
   *  forwarder registers its announced children in. */
  childSessions: ChildSessionRegistry;
  /** Builds the `session/request_permission` payload; the version seam that
   *  lets a v1 adapter send the announced tool call instead of v2's
   *  `title`/`subject`. */
  toPermissionPayload: PermissionPayloadBuilder;
  /** Signals that the prompt's user message was accepted for the turn: v2
   *  resolves the pending insertion acknowledgment here. A version whose
   *  prompt request completes with the turn has nothing to settle at
   *  insertion. */
  onPromptAccepted?: () => void;
  /** Whether the client understands child sessions. A version that gates
   *  child traffic (v1's `subagents` capability) passes `false`: a child's
   *  input request is then presented on the parent session, because a client
   *  that never saw the child announcement cannot answer a request carrying
   *  the child's id. Defaults to advertised, which is v2's baseline. */
  childSessionsAdvertised?: boolean;
}

/** The version-neutral turn runner: it wires one turn's agent traffic onto an
 *  `UpdateSink`, runs the prompt, and completes with the turn's outcome once
 *  the final updates are written. Protocol adapters resolve their pending
 *  prompt from the outcome — v2 at insertion, v1 at completion — and check a
 *  turn that was aborted before its start themselves: what a dropped queued
 *  prompt needs (v2's `-32800` sweep, no updates) is version contract. */
export class TurnRunner {
  constructor(
    private readonly session: Session,
    private readonly options: TurnRunnerOptions
  ) {}

  /** Runs the turn to its end, reporting it through the sink. */
  public async run(turn: AbortController): Promise<TurnOutcome> {
    const {
      childSessions,
      childSessionsAdvertised,
      client,
      elicitationCapability,
      onPromptAccepted,
      prompt,
      promptMessageId,
      sink,
      toPermissionPayload,
    } = this.options;
    const session = this.session;
    const agent = session.agent;
    // Core's agent discards the interrupted turn and returns to idle, so the
    // session accepts prompts again after a cancel.
    const onTurnAborted = (): void => agent.cancelStreaming();
    turn.signal.addEventListener('abort', onTurnAborted, { once: true });

    const forwarded = new Map<string, number>();
    const announcedToolCalls = new Set<string>();
    const pendingNotifications = new Set<Promise<void>>();
    let stopReason = AcpStopReason.END_TURN;
    let turnError: { code: number; message: string } | undefined;

    // A dropped client must not break the running turn, but the failure
    // should stay observable.
    const track = (notification: Promise<void>): Promise<void> => {
      pendingNotifications.add(notification);
      void notification
        .catch(error =>
          logSession(
            session.sessionId,
            'failed to deliver session/update to client',
            'sessionId',
            session.sessionId,
            'error',
            error
          )
        )
        .finally(() => pendingNotifications.delete(notification));
      return notification;
    };

    // The turn's lead pair — the lifecycle snapshot and the user-message echo —
    // goes out at the turn's first pending activity. An input request as the
    // first activity means the turn starts blocked on user action, so the
    // turn leads with `requires_action` instead of `running`; anything else,
    // or the turn's end without one, leads with `running`. The sink's sends
    // run through a FIFO write queue in invocation order, so notifications
    // issued synchronously after the lead cannot precede it on the wire.
    let leadState: 'running' | 'requires_action' | undefined;
    let leadWrite: Promise<unknown> = Promise.resolve();
    const leadWith = (state: 'running' | 'requires_action'): void => {
      if (leadState !== undefined) return;
      leadState = state;
      leadWrite = Promise.all([
        track(sink.notifyState(session, { state })),
        track(sink.notifyUserMessage(session, promptMessageId, prompt.text)),
      ]);
    };

    const forwardState: ForwardMessageState = {
      sink,
      track,
      session,
      forwarded,
      announcedToolCalls,
      openPlans: new Set<string>(),
    };
    // Delegated tasks are presented as child sessions: the forwarder
    // announces them, routes their traffic, and registers every announced
    // child in the connection-lifetime registry.
    const subagents = createSubagentForwarder({
      sink,
      session,
      track,
      childSessions,
    });
    const forward = (message: Message): void => {
      leadWith('running');
      forwardMessage(message, forwardState);
    };
    const onAgentInterrupted = (): void => {
      stopReason = AcpStopReason.CANCELLED;
    };

    agent.on(AgentEvents.MESSAGE, forward);
    agent.on(AgentEvents.TURN_INTERRUPTED, onAgentInterrupted);
    // The parent's reasoning streams through the turn-scoped wiring like its
    // content, so the lead snapshot precedes the first thought chunk too.
    const detachReasoning = forwardReasoning(agent, {
      sink,
      session,
      onActivity: () => leadWith('running'),
    });
    // Tool channels and sub-agents emit on the process-wide bus, whose events
    // carry the owning session id: the parent's own traffic is forwarded, a
    // capable forwarder additionally routes announced children's traffic, and
    // everything else (other sessions) is left to its own turn.
    const onGlobalMessage = (event: AgentMessageEvent): void => {
      const { sessionId, message } = event.detail;
      leadWith('running');
      if (sessionId === agent.sessionId) {
        forwardMessage(message, forwardState);
        return;
      }
      subagents.onChildMessage(sessionId, message);
    };
    const offGlobalMessages = eventOn(EventName.AGENT_MESSAGE, onGlobalMessage);
    // A sub-agent's lifecycle is announced on the parent session; the first
    // announcement of a child precedes any of its traffic.
    const offSubagentStates = eventOn(
      EventName.SUBAGENT,
      (event: { detail: SubagentState }) => {
        if (event.detail.parentSessionId !== agent.sessionId) return;
        leadWith('running');
        subagents.onSubagentState(event.detail);
      }
    );
    // A child's reasoning is streamed on the bus.
    const offChildReasoning = eventOn(
      EventName.AGENT_REASONING_DELTA,
      (event: {
        detail: { sessionId: string; id: string; content: string };
      }) => {
        subagents.onChildReasoning(event.detail.sessionId, event.detail);
      }
    );
    // No TUI answers input requests in this process: unanswered, an approval
    // would block the turn forever. A request from another session is left to
    // that session's own turn — except an announced child's, which the same
    // client answers on the child session.
    let openInputRequests = 0;
    /** Reports `running` again once the `requires_action` block the turn led
     *  with ends: the protocol requires the resume snapshot when progress
     *  continues, and resolving one of several pending requests is not a
     *  resume. */
    const resumeAfterInputRequest = async (): Promise<void> => {
      openInputRequests--;
      if (
        openInputRequests > 0 ||
        leadState !== 'requires_action' ||
        turn.signal.aborted
      )
        return;
      leadState = 'running';
      await track(sink.notifyState(session, { state: 'running' }));
    };
    const offInputRequests = eventOn(
      EventName.REQUEST_INPUT,
      (event: UserInputRequestEvent<ToolSelectionOption>) => {
        const request = event.detail;
        const isChild = subagents.isChildSession(request.sessionId);
        if (request.sessionId !== agent.sessionId && !isChild) return;
        openInputRequests++;
        leadWith('requires_action');
        void answerInputRequest(
          client,
          // An announced child's request is answered on the child session; a
          // client that does not advertise child sessions never sees one, so
          // its request is presented on the parent session instead.
          isChild && childSessionsAdvertised !== false
            ? { sessionId: request.sessionId }
            : session,
          request,
          {
            elicitation: elicitationCapability,
            toPermissionPayload,
            // The turn's abort is the cancel signal: `session/cancel` aborts
            // every live turn of the session, and the abort makes the SDK
            // send `$/cancel_request` and stop waiting (v2 §7) — the turn
            // chain is the in-flight request registry.
            cancellationSignal: turn.signal,
          }
        )
          .then(async answer => {
            // A cancelled turn has no listener left to answer: skip the late
            // emit instead of resolving a request nobody waits on.
            if (turn.signal.aborted) return;
            await resumeAfterInputRequest();
            emitEvent(
              EventName.INPUT_RESPONSE,
              answer,
              request.channelId,
              request.sessionId
            );
          })
          .catch(error =>
            logSession(
              session.sessionId,
              'failed to emit INPUT_RESPONSE for an input request',
              'sessionId',
              session.sessionId,
              'error',
              error
            )
          );
      }
    );
    // Context usage is emitted on the process-wide bus per completed primary
    // step and carries the owning session id: only this session's snapshots
    // are forwarded, so a sub-agent's or another session's usage never bleeds
    // in.
    const offContextUsage = eventOn(
      EventName.CONTEXT_USAGE,
      (event: ContextUsageEvent) => {
        if (event.detail.sessionId !== agent.sessionId) return;
        leadWith('running');
        void track(sink.notifyUsage(session, event.detail));
      }
    );
    // The agent's compaction status flags stream as compaction updates; at
    // most one compaction runs per turn.
    const offCompaction = forwardCompactionStatus(agent, {
      sink,
      session,
      track,
      compactionId: crypto.randomUUID(),
      isCancelled: () => turn.signal.aborted,
      onActivity: () => leadWith('running'),
    });
    try {
      // The prompt's user message is accepted for the turn before the work
      // starts; the adapter settles what its request contract needs here.
      onPromptAccepted?.();
      // A prompt beginning with `/<command>` that names an advertised command
      // runs the command's agent operation instead of reaching the model; any
      // other prompt is submitted as-is.
      const command = parseSlashCommand(prompt.text);
      if (
        command.hasValue() &&
        isAdvertisedCommand(agent, command.value().name)
      ) {
        const slash = command.value();
        logSession(
          session.sessionId,
          'slash command',
          'sessionId',
          session.sessionId,
          'name',
          slash.name
        );
        await executeAgentCommand(agent, slash);
      } else {
        await agent.submitMessage(
          prompt.text,
          isNonEmptyArray(prompt.referencedFiles)
            ? { referencedFiles: prompt.referencedFiles }
            : undefined
        );
      }
    } catch (error) {
      // The turn's own outcome is never the request's response: a failure
      // surfaces as this turn's report, and the adapter shapes it for its
      // contract.
      stopReason = AcpStopReason.ERROR;
      turnError = toTurnError(error);
      logSession(
        session.sessionId,
        'turn failed',
        'sessionId',
        session.sessionId,
        'error',
        turnError.message
      );
    } finally {
      // A turn with no forwarded activity never triggered the lead: report the
      // work as started anyway before the idle snapshot ends it. A failed lead
      // write was already logged by `track`; the flush must not mask the turn's
      // own outcome.
      leadWith('running');
      await leadWrite.catch(() => undefined);
      // Await in-flight updates so they are written before the idle report and
      // reach the client in emission order.
      await Promise.allSettled([...pendingNotifications]);
      // On an aborted turn the sub-agents settle asynchronously (abort runs
      // through delegate_task into the child's loop), while the listeners below
      // detach immediately: give their terminal idle updates a bounded window
      // to reach the client so announced children never stay stuck on running.
      // A no-op once every announced child has already settled.
      await subagents.settle(SUBAGENT_SETTLE_TIMEOUT_MS);
      turn.signal.removeEventListener('abort', onTurnAborted);
      agent.off(AgentEvents.MESSAGE, forward);
      detachReasoning();
      offGlobalMessages();
      offSubagentStates();
      offChildReasoning();
      offInputRequests();
      offContextUsage();
      offCompaction();
      agent.off(AgentEvents.TURN_INTERRUPTED, onAgentInterrupted);
    }

    // A plan board still open at turn end never reached its settled snapshot —
    // the turn was cancelled or failed mid-batch — and must not outlive the
    // turn that reported it.
    removeOpenPlans(forwardState).forEach(removal => track(removal));

    // The idle snapshot ends the turn — after the work's final updates, and
    // before any queued prompt of the session starts its own foreground turn.
    logSession(
      session.sessionId,
      'session/prompt',
      'sessionId',
      session.sessionId,
      'stopReason',
      stopReason
    );
    const snapshot: SessionStateSnapshot = {
      state: 'idle',
      stopReason,
      ...(turnError === undefined ? {} : { error: turnError }),
    };
    await track(sink.notifyState(session, snapshot));
    return turnError === undefined
      ? { stopReason }
      : { stopReason, error: turnError };
  }
}

/** The turn outcome of a failed turn, as a plain JSON-RPC error object: a
 *  `RequestError` keeps its own code, anything else reports as an internal
 *  error. */
function toTurnError(error: unknown): { code: number; message: string } {
  const requestError =
    error instanceof RequestError
      ? error
      : RequestError.internalError(
          undefined,
          error instanceof Error ? error.message : String(error)
        );
  return { code: requestError.code, message: requestError.message };
}

import { RequestError } from '@agentclientprotocol/sdk';
import {
  AgentEvents,
  type ContextUsageEvent,
  type AgentMessageEvent,
  type AgentInstance,
  type SubagentStateChangeEventDetails,
  type ToolSelectionOption,
  emitEvent,
  EventName,
  eventOn,
  type UserInputRequestEvent,
  type SessionId,
} from '@eccentric-agent/core';
import { type Message } from '@eccentric-agent/utils';
import { isNil, isNonEmptyArray } from '@vxti/typed';
import { type PromptContent } from './content-blocks';
import {
  executeAgentCommand,
  isAdvertisedCommand,
  parseSlashCommand,
  type TurnAgent,
} from './commands';
import {
  answerInputRequest,
  type InputRequestClient,
  type PermissionPayloadBuilder,
} from './input-requests';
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

const SUBAGENT_SETTLE_TIMEOUT_MS = 5_000;

export interface TurnError {
  code: number;
  message: string;
}

/**
 * Turn end report for the protocol adapter: the stop reason and, for a failed
 * turn, the JSON-RPC error to surface.
 */
export interface TurnOutcome {
  stopReason: AcpStopReason;
  error?: TurnError;
}

export interface TurnRunnerOptions {
  prompt: PromptContent;
  promptMessageId: string;
  sink: UpdateSink;
  client: InputRequestClient;
  elicitationCapability?: ElicitationCapability;
  /**
   * Connection-lifetime registry the turn's sub-agent forwarder registers
   * announced children in.
   */
  childSessions: ChildSessionRegistry;
  /**
   * Builds the `session/request_permission` payload: the version seam that
   * lets a v1 adapter send the announced tool call instead of v2's
   * `title`/`subject`.
   */
  toPermissionPayload: PermissionPayloadBuilder;
  /**
   * v2 settles its pending insertion acknowledgment here; a version whose
   * prompt request completes with the turn has nothing to settle.
   */
  onPromptAccepted?: () => void;
  /**
   * A version that gates child traffic (v1's `subagents` capability) passes
   * `false`: a child's input request is then presented on the parent session,
   * because a client that never saw the child announcement cannot answer a
   * request carrying the child's id. Defaults to advertised.
   */
  childSessionsAdvertised?: boolean;
}

/**
 * Version-neutral turn runner: wires one turn's agent traffic onto an
 * `UpdateSink`, runs the prompt, and completes with the turn's outcome.
 * Protocol adapters resolve their pending prompt from the outcome — v2 at
 * insertion, v1 at completion — and handle a turn aborted before its start
 * themselves.
 */
export class TurnRunner {
  /** The pair the session registry handed out: the agent is not reachable
   *  from the session, so the runner is built from both halves. */
  constructor(
    private readonly instance: AgentInstance,
    private readonly options: TurnRunnerOptions
  ) {}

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
    const session = this.instance.session;
    // The session's agent drives the turn. Core types the agent half as
    // `AgentBase`, so the turn controls are named here: the runtime agent —
    // core's `Agent`, or the tests' double — always satisfies them.
    const agent = this.instance.agent as TurnAgent;
    // Core's agent discards the interrupted turn and returns to idle, so the
    // session accepts prompts again after a cancel.
    const onTurnAborted = (): void => agent.cancelStreaming();
    turn.signal.addEventListener('abort', onTurnAborted, { once: true });

    const forwarded = new Map<string, number>();
    const announcedToolCalls = new Set<string>();
    const pendingNotifications = new Set<Promise<void>>();
    let stopReason = AcpStopReason.END_TURN;
    let turnError: TurnError | undefined;

    // A dropped client must not break the running turn, but the failure
    // should stay observable.
    const track = (notification: Promise<void>): Promise<void> => {
      pendingNotifications.add(notification);
      void notification
        .catch(error =>
          session.logger.log(
            'failed to deliver session/update to client',
            'error',
            error
          )
        )
        .finally(() => pendingNotifications.delete(notification));
      return notification;
    };

    // The turn's lead pair — the lifecycle snapshot and the user-message echo
    // — goes out at the first activity; an input request as that first
    // activity leads with `requires_action` instead of `running`. The sink's
    // sends run through a FIFO write queue, so notifications issued
    // synchronously after the lead cannot precede it on the wire.
    let leadState: 'running' | 'requires_action' | undefined;
    let leadWrite: Promise<unknown> = Promise.resolve();
    const leadWith = (state: 'running' | 'requires_action'): void => {
      if (leadState !== undefined) return;
      leadState = state;
      leadWrite = Promise.all([
        track(sink.notifyState(session.id, { state })),
        track(sink.notifyUserMessage(session.id, promptMessageId, prompt.text)),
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
    // Reasoning streams through the same turn-scoped wiring, so the lead
    // snapshot precedes the first thought chunk too.
    const detachReasoning = forwardReasoning(agent, {
      sink,
      session,
      onActivity: () => leadWith('running'),
    });
    // Tool channels and sub-agents emit on the process-wide bus with the
    // owning session id in the event: forward this session's traffic, route
    // announced children's through the forwarder, leave other sessions' to
    // their own turn.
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
    const offSubagentStates = eventOn(
      EventName.SUBAGENT,
      (event: { detail: SubagentStateChangeEventDetails }) => {
        if (event.detail.parentSessionId !== agent.sessionId) return;
        leadWith('running');
        subagents.onSubagentState(event.detail);
      }
    );
    const offChildReasoning = eventOn(
      EventName.AGENT_REASONING_DELTA,
      (event: {
        detail: { sessionId: SessionId; id: string; content: string };
      }) => {
        subagents.onChildReasoning(event.detail.sessionId, event.detail);
      }
    );
    // No TUI answers input requests in this process: unanswered, an approval
    // would block the turn forever. A request from another session is left to
    // that session's own turn — except an announced child's, which the same
    // client answers on the child session.
    let openInputRequests = 0;
    /**
     * Reports `running` again once the `requires_action` block the turn led
     * with ends: the protocol requires the resume snapshot when progress
     * continues, and resolving one of several pending requests is not a
     * resume.
     */
    const resumeAfterInputRequest = async (): Promise<void> => {
      openInputRequests--;
      if (
        openInputRequests > 0 ||
        leadState !== 'requires_action' ||
        turn.signal.aborted
      )
        return;
      leadState = 'running';
      await track(sink.notifyState(session.id, { state: 'running' }));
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
          // client that does not advertise child sessions sees it on the
          // parent instead. The child has no `Session` object, so its updates
          // are addressed by id and borrow this turn's logger.
          isChild && childSessionsAdvertised !== false
            ? { id: request.sessionId, logger: session.logger }
            : session,
          request,
          {
            elicitation: elicitationCapability,
            toPermissionPayload,
            // `session/cancel` aborts every live turn, and the abort makes
            // the SDK send `$/cancel_request` (v2 §7) — the turn chain is the
            // in-flight request registry.
            cancellationSignal: turn.signal,
          }
        )
          .then(async answer => {
            // A cancelled turn has no listener left to answer.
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
            session.logger.log(
              'failed to emit INPUT_RESPONSE for an input request',
              'error',
              error
            )
          );
      }
    );
    const offContextUsage = eventOn(
      EventName.CONTEXT_USAGE,
      (event: ContextUsageEvent) => {
        if (event.detail.sessionId !== agent.sessionId) return;
        leadWith('running');
        void track(sink.notifyUsage(this.instance, event.detail));
      }
    );
    const offCompaction = forwardCompactionStatus(agent, {
      sink,
      session,
      track,
      compactionId: crypto.randomUUID(),
      isCancelled: () => turn.signal.aborted,
      onActivity: () => leadWith('running'),
    });

    try {
      onPromptAccepted?.();
      const command = parseSlashCommand(prompt.text);
      if (
        command.hasValue() &&
        isAdvertisedCommand(agent, command.value().name)
      ) {
        const slash = command.value();
        session.logger.log('slash command', 'name', slash.name);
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
      stopReason = AcpStopReason.ERROR;
      turnError = toTurnError(error);
      session.logger.log('turn failed', 'error', turnError.message);
    } finally {
      // A turn with no forwarded activity never triggered the lead; a failed
      // lead write was already logged by `track`.
      leadWith('running');
      await leadWrite.catch(() => undefined);
      // Await in-flight updates so they reach the client before the idle
      // report, in emission order.
      await Promise.allSettled([...pendingNotifications]);
      // Aborted sub-agents settle asynchronously while these listeners detach
      // immediately: give their terminal updates a bounded window so announced
      // children never stay stuck on `running`.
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

    // A plan board open at turn end never reached its settled snapshot and
    // must not outlive the turn that reported it.
    removeOpenPlans(forwardState).forEach(removal => track(removal));

    // The idle snapshot ends the turn, before any queued prompt starts its own turn.
    session.logger.log('session/prompt', 'stopReason', stopReason);
    const snapshot: SessionStateSnapshot = {
      state: 'idle',
      stopReason,
      ...(isNil(turnError) ? {} : { error: turnError }),
    };
    await track(sink.notifyState(session.id, snapshot));
    return isNil(turnError) ? { stopReason } : { stopReason, error: turnError };
  }
}

/**
 * The failed turn's outcome as a plain JSON-RPC error: a `RequestError` keeps
 * its own code, anything else reports as an internal error.
 */
function toTurnError(error: unknown): TurnError {
  const requestError =
    error instanceof RequestError
      ? error
      : RequestError.internalError(
          undefined,
          error instanceof Error ? error.message : String(error)
        );
  return { code: requestError.code, message: requestError.message };
}

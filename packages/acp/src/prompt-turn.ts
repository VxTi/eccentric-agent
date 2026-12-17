import {
  RequestError,
  type AgentRequestContext,
  type ClientSessionCapabilities,
  type ElicitationCapabilities,
  type PlanCapabilities,
  type PromptRequest,
  type PromptResponse,
  type SubagentCapabilities,
} from '@agentclientprotocol/sdk';
import {
  AgentEvents,
  type ContextUsageEvent,
  type AgentMessageEvent,
  type Session,
  type SessionManager,
  type SubagentState,
  type ToolSelectionOption,
  emitEvent,
  EventName,
  eventOn,
  type UserInputRequestEvent,
} from '@eccentric-agent/core';
import { type Message } from '@eccentric-agent/utils';
import { isNil, isNonEmptyArray } from '@vxti/typed';
import { joinContentBlockText, type PromptContent } from './content-blocks';
import {
  executeAgentCommand,
  isAdvertisedCommand,
  parseSlashCommand,
} from './commands';
import { answerInputRequest } from './input-requests';
import { log, logSession } from './logger';
import { createSubagentForwarder } from './subagents';
import { AcpStopReason } from './types';
import {
  type ForwardMessageState,
  forwardCompactionStatus,
  forwardMessage,
  notifyUsageUpdate,
} from './update-mapper';

/** How long an aborted turn waits for its announced sub-agents to report
 *  their terminal state before the turn's listeners detach. */
const SUBAGENT_SETTLE_TIMEOUT_MS = 5_000;

/** The client capabilities a turn needs: nothing means every gated feature
 *  stays off. */
export interface TurnCapabilities {
  sessionCapabilities?: ClientSessionCapabilities;
  planCapability?: PlanCapabilities;
  elicitationCapability?: ElicitationCapabilities;
  /** The client's `subagents` capability: present means delegated tasks are
   *  presented as child sessions; absent means the flattened parent-only
   *  view. */
  subagentsCapability?: SubagentCapabilities;
}

/** Serializes a prompt behind the session's live turn chain. */
export async function runPrompt(
  sessions: SessionManager,
  ctx: AgentRequestContext<PromptRequest>,
  capabilities: TurnCapabilities = {}
): Promise<PromptResponse> {
  const lookup = sessions.get(ctx.params.sessionId);
  if (!lookup.hasValue()) {
    log(
      'session/prompt',
      'sessionId',
      ctx.params.sessionId,
      'error',
      'sessionNotFound'
    );
    throw RequestError.sessionNotFound(ctx.params.sessionId);
  }
  const session = lookup.value();
  logSession(
    session.sessionId,
    'session/prompt',
    'sessionId',
    session.sessionId,
    'blocks',
    ctx.params.prompt.length
  );
  // Validation happens before a turn is created, so a rejected prompt leaves
  // no half-initialised turn behind and the session stays usable.
  const prompt = joinContentBlockText(ctx.params.prompt);
  return session.enqueueTurn(turn =>
    runTurn(session, ctx, turn, { ...capabilities, prompt })
  );
}

export async function runTurn(
  session: Session,
  ctx: AgentRequestContext<PromptRequest>,
  turn: AbortController,
  options: TurnCapabilities & { prompt: PromptContent }
): Promise<PromptResponse> {
  const {
    sessionCapabilities,
    planCapability,
    elicitationCapability,
    subagentsCapability,
    prompt,
  } = options;
  // The turn may have been queued when the session was cancelled; never
  // start a turn that was cancelled before it began.
  if (turn.signal.aborted) {
    logSession(
      session.sessionId,
      'session/prompt',
      'sessionId',
      session.sessionId,
      'stopReason',
      AcpStopReason.CANCELLED
    );
    return { stopReason: AcpStopReason.CANCELLED };
  }

  const agent = session.agent;
  // Core's agent discards the interrupted turn and returns to idle, so the
  // session accepts prompts again after a cancel.
  const onTurnAborted = (): void => agent.cancelStreaming();
  turn.signal.addEventListener('abort', onTurnAborted, { once: true });

  const forwarded = new Map<string, number>();
  const announcedToolCalls = new Set<string>();
  const pendingNotifications = new Set<Promise<void>>();
  let stopReason = AcpStopReason.END_TURN;

  // A dropped client must not break the running turn, but the failure
  // should stay observable.
  const track = (notification: Promise<void>): void => {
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
  };

  const forwardState: ForwardMessageState = {
    client: ctx.client,
    session,
    track,
    forwarded,
    announcedToolCalls,
    sessionCapabilities,
    planCapability,
  };
  // With the `subagents` capability, delegated tasks are presented as child
  // sessions: the forwarder announces them and routes their traffic. Without
  // it, children stay flattened into the parent's view (today's behaviour).
  const subagents = isNil(subagentsCapability)
    ? undefined
    : createSubagentForwarder({
        client: ctx.client,
        session,
        track,
        sessionCapabilities,
        planCapability,
      });
  const forward = (message: Message): void =>
    forwardMessage(message, forwardState);
  const onAgentInterrupted = (): void => {
    stopReason = AcpStopReason.CANCELLED;
  };

  agent.on(AgentEvents.MESSAGE, forward);
  agent.on(AgentEvents.TURN_INTERRUPTED, onAgentInterrupted);
  // Tool channels and sub-agents emit on the process-wide bus, whose events
  // carry the owning session id: the parent's own traffic is forwarded, a
  // capable forwarder additionally routes announced children's traffic, and
  // everything else (other sessions) is left to its own turn.
  const onGlobalMessage = (event: AgentMessageEvent): void => {
    const { sessionId, message } = event.detail;
    if (sessionId === agent.sessionId) {
      if (subagents && !subagents.forwardsParentMessage(message)) return;
      forward(message);
      return;
    }
    subagents?.onChildMessage(sessionId, message);
  };
  const offGlobalMessages = eventOn(EventName.AGENT_MESSAGE, onGlobalMessage);
  // A sub-agent's lifecycle is announced on the parent session; the first
  // announcement of a child precedes any of its traffic.
  const offSubagentStates = eventOn(
    EventName.SUBAGENT,
    (event: { detail: SubagentState }) => {
      if (event.detail.parentSessionId !== agent.sessionId) return;
      subagents?.onSubagentState(event.detail);
    }
  );
  // A child's reasoning is streamed on the bus; the parent's own reasoning
  // arrives through the instance subscription set up in session/new.
  const offChildReasoning = eventOn(
    EventName.AGENT_REASONING_DELTA,
    (event: { detail: { sessionId: string; id: string; content: string } }) => {
      subagents?.onChildReasoning(event.detail.sessionId, event.detail);
    }
  );
  // No TUI answers input requests in this process: unanswered, an approval
  // would block the turn forever. A request from another session is left to
  // that session's own turn — except an announced child's, which the same
  // client answers on the child session.
  const offInputRequests = eventOn(
    EventName.REQUEST_INPUT,
    (event: UserInputRequestEvent<ToolSelectionOption>) => {
      const request = event.detail;
      if (
        request.sessionId !== agent.sessionId &&
        !subagents?.isChildSession(request.sessionId)
      )
        return;
      void answerInputRequest(
        ctx.client,
        subagents?.isChildSession(request.sessionId)
          ? ({ sessionId: request.sessionId } as Session)
          : session,
        request,
        elicitationCapability
      )
        .then(options => {
          // A cancelled turn has no listener left to answer: skip the late
          // emit instead of resolving a request nobody waits on.
          if (turn.signal.aborted) return;
          emitEvent(
            EventName.INPUT_RESPONSE,
            options,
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
  // step and carries the owning session id: only this session's snapshots are
  // forwarded, so a sub-agent's or another session's usage never bleeds in.
  const offContextUsage = eventOn(
    EventName.CONTEXT_USAGE,
    (event: ContextUsageEvent) => {
      if (event.detail.sessionId !== agent.sessionId) return;
      track(notifyUsageUpdate(ctx.client, session, event.detail));
    }
  );
  // A client advertising `session.compaction` sees the agent's compaction
  // status flags as compaction updates; at most one compaction runs per turn.
  const offCompaction = sessionCapabilities?.compaction
    ? forwardCompactionStatus(agent, {
        client: ctx.client,
        session,
        track,
        compactionId: crypto.randomUUID(),
        isCancelled: () => turn.signal.aborted,
      })
    : undefined;
  try {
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
    // Await in-flight updates so they are written before the response and
    // reach the client in emission order.
    await Promise.allSettled([...pendingNotifications]);
  } finally {
    // On an aborted turn the sub-agents settle asynchronously (abort runs
    // through delegate_task into the child's loop), while the listeners below
    // detach immediately: give their terminal `idle` updates a bounded window
    // to reach the client so announced children never stay stuck on `running`.
    // A no-op once every announced child has already settled.
    await subagents?.settle(SUBAGENT_SETTLE_TIMEOUT_MS);
    turn.signal.removeEventListener('abort', onTurnAborted);
    agent.off(AgentEvents.MESSAGE, forward);
    offGlobalMessages();
    offSubagentStates();
    offChildReasoning();
    offInputRequests();
    offContextUsage();
    offCompaction?.();
    agent.off(AgentEvents.TURN_INTERRUPTED, onAgentInterrupted);
  }

  logSession(
    session.sessionId,
    'session/prompt',
    'sessionId',
    session.sessionId,
    'stopReason',
    stopReason
  );
  return { stopReason };
}

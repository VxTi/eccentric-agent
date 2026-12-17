import {
  RequestError,
  type AgentRequestContext,
  type ClientSessionCapabilities,
  type ElicitationCapabilities,
  type PlanCapabilities,
  type PromptRequest,
  type PromptResponse,
} from '@agentclientprotocol/sdk';
import {
  AgentEvents,
  type ContextUsageEvent,
  type AgentMessageEvent,
  type Session,
  type SessionManager,
  type ToolSelectionOption,
  emitEvent,
  EventName,
  eventOn,
  type UserInputRequestEvent,
} from '@eccentric-agent/core';
import { type Message } from '@eccentric-agent/utils';
import { isNonEmptyArray } from '@vxti/typed';
import { joinContentBlockText, type PromptContent } from './content-blocks';
import { answerInputRequest } from './input-requests';
import { log, logSession } from './logger';
import { AcpStopReason } from './types';
import {
  type ForwardMessageState,
  forwardCompactionStatus,
  forwardMessage,
  notifyUsageUpdate,
} from './update-mapper';

/** The client capabilities a turn needs: nothing means every gated feature
 *  stays off. */
export interface TurnCapabilities {
  sessionCapabilities?: ClientSessionCapabilities;
  planCapability?: PlanCapabilities;
  elicitationCapability?: ElicitationCapabilities;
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
  const { sessionCapabilities, planCapability, elicitationCapability, prompt } =
    options;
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
  const forward = (message: Message): void =>
    forwardMessage(message, forwardState);
  const onAgentInterrupted = (): void => {
    stopReason = AcpStopReason.CANCELLED;
  };

  agent.on(AgentEvents.MESSAGE, forward);
  agent.on(AgentEvents.TURN_INTERRUPTED, onAgentInterrupted);
  // Tool channels emit on the process-wide bus, whose events carry the owning
  // session id: only traffic belonging to this session is forwarded, so
  // concurrent turns on other sessions never bleed in here.
  const onGlobalMessage = (event: AgentMessageEvent): void => {
    if (event.detail.sessionId !== agent.sessionId) return;
    forward(event.detail.message);
  };
  const offGlobalMessages = eventOn(EventName.AGENT_MESSAGE, onGlobalMessage);
  // No TUI answers input requests in this process: unanswered, an approval
  // would block the turn forever. A request from another session is left to
  // that session's own turn.
  const offInputRequests = eventOn(
    EventName.REQUEST_INPUT,
    (event: UserInputRequestEvent<ToolSelectionOption>) => {
      const request = event.detail;
      if (request.sessionId !== agent.sessionId) return;
      void answerInputRequest(
        ctx.client,
        session,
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
    await agent.submitMessage(
      prompt.text,
      isNonEmptyArray(prompt.referencedFiles)
        ? { referencedFiles: prompt.referencedFiles }
        : undefined
    );
    // Await in-flight updates so they are written before the response and
    // reach the client in emission order.
    await Promise.allSettled([...pendingNotifications]);
  } finally {
    turn.signal.removeEventListener('abort', onTurnAborted);
    agent.off(AgentEvents.MESSAGE, forward);
    offGlobalMessages();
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

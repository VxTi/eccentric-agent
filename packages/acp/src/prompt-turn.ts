import {
  RequestError,
  type AgentRequestContext,
  type PromptRequest,
  type PromptResponse,
} from '@agentclientprotocol/sdk';
import {
  AgentEvents,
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
import { joinContentBlockText } from './content-blocks';
import { requestPermissionFromClient } from './input-requests';
import { log, logSession } from './logger';
import { AcpStopReason } from './types';
import { type ForwardMessageState, forwardMessage } from './update-mapper';

/** Serializes a prompt behind the session's live turn chain. */
export async function runPrompt(
  sessions: SessionManager,
  ctx: AgentRequestContext<PromptRequest>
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
  return session.enqueueTurn(turn => runTurn(session, ctx, turn));
}

export async function runTurn(
  session: Session,
  ctx: AgentRequestContext<PromptRequest>,
  turn: AbortController
): Promise<PromptResponse> {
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
      void requestPermissionFromClient(ctx.client, session, request).then(
        options =>
          emitEvent(
            EventName.INPUT_RESPONSE,
            options,
            request.channelId,
            request.sessionId
          )
      );
    }
  );
  try {
    await agent.submitMessage(joinContentBlockText(ctx.params.prompt));
    // Await in-flight updates so they are written before the response and
    // reach the client in emission order.
    await Promise.allSettled([...pendingNotifications]);
  } finally {
    turn.signal.removeEventListener('abort', onTurnAborted);
    agent.off(AgentEvents.MESSAGE, forward);
    offGlobalMessages();
    offInputRequests();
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

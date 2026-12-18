import {
  RequestError,
  type AgentRequestContext,
  type CloseSessionRequest,
  type ResumeSessionRequest,
  type ResumeSessionResponse,
} from '@agentclientprotocol/sdk/experimental/v2';
import { isNotNil } from '@vxti/typed';
import { buildConfigOptions } from './config-options';
import { toAvailableCommands } from './commands';
import { logSession } from '../logger';
import { type LifecycleOptions, rejectChildSession } from '../common/lifecycle';
import { notifyStateUpdate } from './update-mapper';

/** Handles `session/resume`: synchronizes the session's state, not its
 *  conversation — the response carries the current config options and
 *  commands, and a current `state_update` snapshot precedes it. */
export async function resumeSession(
  options: LifecycleOptions,
  ctx: AgentRequestContext<ResumeSessionRequest>
): Promise<ResumeSessionResponse> {
  const { sessionId } = ctx.params;
  rejectChildSession(options.childSessions, sessionId, 'session/resume');
  const lookup = options.sessions.get(sessionId);
  if (!lookup.hasValue()) {
    // Policy: an id this process does not hold is unknown. Nothing is
    // persisted — no transcript, no config snapshot — so a session cannot be
    // reconstructed after its connection (or the process) ended, and the
    // `-32002` with the structured `sessionId` data says so, the same code
    // the other session handlers use for unknown ids.
    throw RequestError.sessionNotFound(sessionId);
  }
  const session = lookup.value();
  const replayFrom = ctx.params.replayFrom;
  if (isNotNil(replayFrom) && replayFrom.type !== 'start') {
    // Unsupported cursors are rejected without replaying anything (v2
    // `session/resume`); `{ type: 'start' }` is the only cursor this agent
    // could ever honor.
    throw RequestError.invalidParams(
      replayFrom,
      `Unsupported replay cursor type \`${replayFrom.type}\`.`
    );
  }
  if (isNotNil(replayFrom)) {
    // Replay of conversation history is unsupported: no transcript is
    // persisted, so there is no history to replay and no `replay_complete` is
    // sent. The successful response still closes the replay window — a replay
    // is truncated only when it ends without `replay_complete` AND without a
    // successful response — but a client that needs the history must create a
    // new session. Announced child sessions are held as ids only, so the
    // resume mirrors nothing for them: live children keep streaming through
    // their delegating turn, settled ones are gone.
    logSession(
      sessionId,
      'session/resume replay unsupported',
      'sessionId',
      sessionId
    );
  }
  // The resumed session keeps what it was created with: the request's
  // `mcpServers`/`additionalDirectories` are not re-applied to a live agent,
  // and `systemPrompt` is not advertised (clients MUST NOT send it).
  logSession(sessionId, 'session/resume', 'sessionId', sessionId);
  // The snapshot reports the foreground state the client resumes into: a
  // pending turn keeps streaming its own updates and its final idle, so the
  // snapshot only distinguishes running from idle.
  await notifyStateUpdate(
    ctx.client,
    session,
    session.hasPendingTurns ? { state: 'running' } : { state: 'idle' }
  );
  return {
    configOptions: buildConfigOptions(session.agent),
    availableCommands: toAvailableCommands(session.agent),
  };
}

/** Handles `session/close`: cancels the session's ongoing work, answers its
 *  held prompts with `-32800`, and tears the session down before responding;
 *  no further traffic for the session follows on the connection. */
export async function closeSession(
  options: LifecycleOptions,
  ctx: AgentRequestContext<CloseSessionRequest>
): Promise<void> {
  const { sessionId } = ctx.params;
  rejectChildSession(options.childSessions, sessionId, 'session/close');
  const lookup = options.sessions.get(sessionId);
  // Closing a session that does not exist or is not active succeeds (v2
  // `session/close`; clients treat `-32002` as a successful close).
  if (!lookup.hasValue()) return;
  const session = lookup.value();
  logSession(sessionId, 'session/close', 'sessionId', sessionId);
  // Prompts received but never inserted are answered with `-32800`, exactly
  // as `session/cancel` answers them; inserted prompts keep resolving with
  // their message id.
  options.prompts.get(sessionId)?.dropAllHeld();
  // Interrupting the turns aborts their cancellation signals, which cancels
  // every pending permission/elicitation with `$/cancel_request` (v2 §7) and
  // lets each turn deliver its final updates and its idle snapshot.
  session.interruptTurns();
  // The interrupted work's idle snapshots must precede the close response:
  // this no-op turn joins the live chain behind them.
  await session.enqueueTurn(() => Promise.resolve());
  // The registry entries die with the session: teardown detaches the session's
  // watchers and sweeps its prompt registry, and its children are forgotten.
  options.childSessions.removeParent(sessionId);
  options.sessions.teardown(sessionId);
}

import {
  RequestError,
  type AgentRequestContext,
  type CloseSessionRequest,
  type ResumeSessionRequest,
  type ResumeSessionResponse,
} from '@agentclientprotocol/sdk/experimental/v2';
import { type Session, type SessionManager } from '@eccentric-agent/core';
import { isNil, isNotNil } from '@vxti/typed';
import {
  buildConfigOptions,
  type ConfigOption,
  watchConfigOptions,
} from './config-options';
import { toAvailableCommands, watchSkillCommands } from './commands';
import { log, logSession } from './logger';
import { type PromptRegistry } from './prompt-turn';
import { type ChildSessionRegistry } from './subagents';
import { notifyStateUpdate } from './update-mapper';

/** Everything the baseline lifecycle handlers need from the ACP wiring. */
export interface LifecycleOptions {
  sessions: SessionManager;
  /** The per-session prompt registries; `session/close` sweeps the closed
   *  session's held prompts. */
  prompts: Map<string, PromptRegistry>;
  childSessions: ChildSessionRegistry;
}

/** What `setupSession` delivers to the client on the adapter's behalf: the
 *  send shapes are the version seam, the setup steps are shared. */
export interface SessionSetupSends {
  /** Delivers the current command list; re-run on every skill change. */
  notifyCommands: () => Promise<void>;
  /** Delivers config option updates; a version that gates them on a client
   *  capability passes nothing and gets no watcher. */
  notifyConfigOptions?: (options: ConfigOption[]) => Promise<void>;
}

/** Sets a freshly created session up before its `session/new` response: MCP
 *  servers start so their tools are available to the first turn, skills are
 *  discovered (their names are the advertised slash commands), and the
 *  command/config watchers live as long as the session. Failures are logged,
 *  never thrown — a failed startup must not fail the session. */
export async function setupSession(
  session: Session,
  mcpServerCount: number,
  sends: SessionSetupSends
): Promise<void> {
  const { notifyCommands, notifyConfigOptions } = sends;
  if (mcpServerCount > 0) {
    const loaded = await session.agent.loadMcpServers();
    if (!loaded) {
      logSession(
        session.sessionId,
        'session/new',
        'one or more mcp servers failed to start'
      );
    }
  }
  const skillsLoaded = await session.agent.loadSkills();
  if (!skillsLoaded) {
    logSession(session.sessionId, 'session/new', 'skill discovery failed');
  }
  // The advertised slash commands follow the skills: re-sent on every skill
  // change, and sent once here, after the agent is fully set up.
  const detachSkills = watchSkillCommands(
    session.agent,
    session.sessionId,
    notifyCommands
  );
  session.lifetimeController.signal.addEventListener('abort', detachSkills, {
    once: true,
  });
  if (notifyConfigOptions === undefined) return;
  const detachConfigOptions = watchConfigOptions(
    session.agent,
    notifyConfigOptions
  );
  session.lifetimeController.signal.addEventListener(
    'abort',
    detachConfigOptions,
    { once: true }
  );
}

/** v2: the only client message that may name a child session is the
 *  `session/cancel` notification (ignored — children advertise no
 *  `capabilities.cancel`); every request naming a child is answered with
 *  `-32602`. */
export function rejectChildSession(
  childSessions: ChildSessionRegistry,
  sessionId: string,
  method: string
): void {
  if (!childSessions.isChildSession(sessionId)) return;
  throw RequestError.invalidParams(
    undefined,
    `${method} cannot address the child session ${sessionId}`
  );
}

/** The `session/list` wire types, structurally: both protocol versions
 *  declare the same shape, so the handler is shared. */
export interface ListSessionsParams {
  cwd?: string | null;
  cursor?: string | null;
}

/** `SessionInfo` carries only what this agent can report without inventing
 *  it: no `title` (`session/set_title` is not supported) and no `updatedAt`
 *  (no activity timestamp is kept). */
export interface ListedSession {
  sessionId: string;
  cwd: string;
}

export interface ListSessionsResult {
  sessions: ListedSession[];
}

/** Handles `session/list`: the sessions this agent process holds. This agent
 *  persists no session registry or transcripts, so a session from a prior
 *  process run — or from a dropped connection, whose teardown tears its
 *  sessions down — does not exist and is never listed. */
export function listSessions(
  options: Pick<LifecycleOptions, 'sessions'>,
  params: ListSessionsParams
): ListSessionsResult {
  // Only same-directory sessions match the filter: subdirectories and
  // additional directories do not (`session/list`).
  const cwd = params.cwd ?? undefined;
  const sessions = options.sessions
    .list()
    .filter(session => isNil(cwd) || session.agent.cwd === cwd)
    .map(toSessionInfo);
  log('session/list', 'sessions', sessions.length);
  return { sessions };
}

function toSessionInfo(session: Session): ListedSession {
  return { sessionId: session.sessionId, cwd: session.agent.cwd };
}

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

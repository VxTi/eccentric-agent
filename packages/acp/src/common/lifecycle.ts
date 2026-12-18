import { RequestError } from '@agentclientprotocol/sdk/experimental/v2';
import { type Session, type SessionManager } from '@eccentric-agent/core';
import { isNil } from '@vxti/typed';
import { type ConfigOption, watchConfigOptions } from './config-options';
import { watchSkillCommands } from './commands';
import { log, logSession } from '../logger';
import { type PromptRegistry } from './prompt-registry';
import { type ChildSessionRegistry } from './subagents';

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

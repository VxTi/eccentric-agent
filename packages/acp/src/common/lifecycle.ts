import type { SessionPromptRegistry } from './prompt-registry';
import type { ChildSessionRegistry } from './sub-agents';
import { v2 } from '../acp';
import {
  AgentEvents,
  AgentInstanceEvent,
  type AgentInstance,
  type SessionId,
  type SessionManager,
  GlobalLogger,
} from '@eccentric-agent/core';
import { isNil } from '@vxti/typed';
import { type ConfigOption, toConfigOptions } from './config-options';

/** Everything the baseline lifecycle handlers need from the ACP wiring. */
export interface LifecycleOptions {
  sessionManager: SessionManager;
  prompts: Map<string, SessionPromptRegistry>;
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
  /** Delivers the session title as a `session_info_update`; re-run on every
   *  conversation summary the agent generates. */
  notifySessionInfo: (title: string) => Promise<void>;
}

/** Sets a freshly created session up before its `session/new` response: MCP
 *  servers start so their tools are available to the first turn, skills are
 *  discovered (their names are the advertised slash commands), and the
 *  command/config/session-info watchers live as long as the session. Failures
 *  are logged, never thrown — a failed startup must not fail the session. */
export async function setupSession(
  instance: AgentInstance,
  sends: SessionSetupSends
): Promise<void> {
  const { session, agent, logger } = instance;
  const { signal } = session.lifetimeController;

  const { notifyConfigOptions, notifySessionInfo } = sends;

  // Registered before `initialize` so a failure during it is captured. Each
  // load failure is emitted by its owner: the registries on the instance,
  // skill discovery on the agent.
  instance.listen(
    AgentInstanceEvent.MCP_LOAD_FAILURE,
    () => logger.log('session/new one or more mcp servers failed to start'),
    signal
  );
  agent.listen(
    AgentEvents.SKILL_LOAD_FAILED,
    () => logger.log('session/new skill discovery failed'),
    signal
  );

  await instance.initialize();
  watchSkillStateChanges(instance, sends, signal);

  // The session title follows the conversation: re-sent on every summary the
  // agent generates, starting with the one after the first turn.
  agent.listen(
    AgentEvents.CONVERSATION_SUMMARY,
    title => {
      notifySessionInfo(title).catch(error => {
        logger.log('failed to deliver session_info_update to client', {
          error,
        });
      });
    },
    signal
  );

  if (isNil(notifyConfigOptions)) return;
  watchConfigOptions(instance, notifyConfigOptions, signal);
}

function watchSkillStateChanges(
  instance: AgentInstance,
  sends: SessionSetupSends,
  signal: AbortSignal
): void {
  const events = [
    AgentEvents.SKILL_LOADED,
    AgentEvents.SKILL_ACTIVATED,
    AgentEvents.SKILL_DEACTIVATED,
  ] as const;
  events.forEach(event =>
    instance.agent.listen(
      event,
      () => {
        sends
          .notifyCommands()
          .catch(error =>
            instance.logger.log(
              'failed to deliver available_commands_update to client',
              { error }
            )
          );
      },
      signal
    )
  );
}

/** Subscribes to the agent's config and model changes and reports each one to
 *  the client as a config option update. The events are agent-instance
 *  emissions, so the subscription only ever sees this session's changes.
 *  `send` receives the neutral option set; the version adapter maps it onto
 *  its wire shape. Returns a detach function. */
function watchConfigOptions(
  instance: AgentInstance,
  notifyConfigOptions: (options: ConfigOption[]) => Promise<void>,
  signal: AbortSignal
): void {
  const { agent, logger } = instance;
  agent.listen(
    AgentEvents.CONFIG_CHANGE,
    (): void => {
      notifyConfigOptions(toConfigOptions(agent)).catch(error =>
        logger.log('failed to deliver config_option_update to client', {
          error,
        })
      );
    },
    signal
  );
}

/** v2: the only client message that may name a child session is the
 *  `session/cancel` notification (ignored — children advertise no
 *  `capabilities.cancel`); every request naming a child is answered with
 *  `-32602`. */
export function rejectChildSession(
  childSessions: ChildSessionRegistry,
  sessionId: SessionId,
  method: string
): void {
  if (!childSessions.isChildSession(sessionId)) return;
  throw v2.RequestError.invalidParams(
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
  sessionId: SessionId;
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
  options: Pick<LifecycleOptions, 'sessionManager'>,
  params: ListSessionsParams
): ListSessionsResult {
  // Only same-directory sessions match the filter: subdirectories and
  // additional directories do not (`session/list`).
  const cwd = params.cwd ?? undefined;
  const sessions = options.sessionManager
    .list()
    .filter(({ agent }) => isNil(cwd) || agent.cwd === cwd)
    .map(toSessionInfo);
  GlobalLogger.log('session/list', { sessions: sessions.length });
  return { sessions };
}

function toSessionInfo(instance: AgentInstance): ListedSession {
  return { sessionId: instance.session.id, cwd: instance.agent.cwd };
}

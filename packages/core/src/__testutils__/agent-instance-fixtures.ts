// Type-only imports: agent.ts and session.ts pull in heavy modules, and this
// fixture is part of vi.mock module graphs that must not load them.
import type { AgentInstance } from '../agent';
import { Logger } from '../logger';
import type { Session } from '../session/session';

/** Accepts any agent double exposing a session, not just `MockAgent`. */
export function mockAgentInstance(agent: { session: Session }): AgentInstance {
  return {
    agent: agent as unknown as AgentInstance['agent'],
    session: agent.session,
    logger: Logger.fromSession(agent.session.id),
  };
}

import type { SessionMcpServer } from '../mcp';
import { optional, type Optional } from '@eccentric-agent/utils';
import { Agent, type AgentFactory } from '../agent';
import { createSessionLogger } from '../logger';
import { Session } from './session';

export class SessionManager {
  private readonly _sessions = new Map<string, Session>();
  private readonly _factory: AgentFactory;

  constructor(factory: AgentFactory = props => new Agent(props)) {
    this._factory = factory;
  }

  public create({
    cwd,
    mcpServers,
  }: {
    cwd: string;
    mcpServers?: SessionMcpServer[];
  }): Session {
    const controller = new AbortController();
    const agent = this._factory({ cwd, signal: controller.signal, mcpServers });
    if (this._sessions.has(agent.sessionId)) {
      throw new Error(
        `Session id "${agent.sessionId}" is already registered; the agent factory returned a duplicate id.`
      );
    }
    const logger = createSessionLogger(agent.sessionId);
    const session = new Session({
      agent,
      lifetimeController: controller,
      logger,
    });
    this._sessions.set(agent.sessionId, session);
    return session;
  }

  public get(sessionId: string): Optional<Session> {
    return optional(this._sessions.get(sessionId));
  }

  /** The sessions the manager currently holds. Read-only view for consumers
   *  that enumerate sessions (e.g. a protocol `session/list` handler). */
  public list(): Session[] {
    return [...this._sessions.values()];
  }

  /** Tears one session down and drops it from the registry; an unknown
   *  sessionId leaves the registry unchanged. */
  public teardown(sessionId: string): void {
    this._sessions.get(sessionId)?.lifetimeController.abort();
    this._sessions.delete(sessionId);
  }

  /** Tears every session down once the client connection is gone. */
  public teardownAll(): void {
    this._sessions.forEach(session => session.lifetimeController.abort());
    this._sessions.clear();
  }
}

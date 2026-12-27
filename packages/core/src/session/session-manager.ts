import type { SessionMcpServer } from '../mcp';
import { optional, type Optional } from '@eccentric-agent/utils';
import {
  createAgentInstance,
  type AgentInstanceFactory,
  type AgentInstance,
} from '../agent';
import type { SessionId } from './session';

/** The registry of live sessions. It stores the `AgentInstance` pair the
 *  agent factory built — the pairing lives where it is created, so consumers
 *  pick the half they need instead of the session carrying an agent
 *  back-reference. */
export class SessionManager {
  private readonly _instances = new Map<string, AgentInstance>();
  private readonly _factory: AgentInstanceFactory;

  constructor(factory: AgentInstanceFactory = createAgentInstance) {
    this._factory = factory;
  }

  public create(props: {
    cwd: string;
    mcpServers?: SessionMcpServer[];
    sessionId?: SessionId;
  }): AgentInstance {
    const { cwd, mcpServers, sessionId } = props;
    const lifetimeController = new AbortController();
    // The factory builds the agent and, with it, the session that owns the
    // lifetime controller and the per-session emitter.
    const instance = this._factory({
      cwd,
      signal: lifetimeController.signal,
      lifetimeController,
      mcpServers,
      sessionId,
    });
    if (this._instances.has(instance.session.id)) {
      throw new Error(
        `Session id "${instance.session.id}" is already registered; the agent factory returned a duplicate id.`
      );
    }
    this._instances.set(instance.session.id, instance);
    return instance;
  }

  public get(sessionId: SessionId): Optional<AgentInstance> {
    return optional(this._instances.get(sessionId));
  }

  /** The agent-session pairs the manager currently holds. Read-only view for
   *  consumers that enumerate sessions (e.g. a protocol `session/list`
   *  handler); the agent half carries the `cwd` such handlers filter on. */
  public list(): AgentInstance[] {
    return [...this._instances.values()];
  }

  /** Tears one session down and drops it from the registry; an unknown
   *  sessionId leaves the registry unchanged. */
  public teardown(sessionId: SessionId): void {
    this._instances.get(sessionId)?.session.lifetimeController.abort();
    this._instances.delete(sessionId);
  }

  /** Tears every session down once the client connection is gone. */
  public teardownAll(): void {
    this._instances.forEach(instance =>
      instance.session.lifetimeController.abort()
    );
    this._instances.clear();
  }
}

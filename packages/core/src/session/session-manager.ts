import { isNotNil } from '@vxti/typed';
import type { AgentInstance, AgentInstanceFactory } from '../agent-instance';
import type { SessionMcpServer } from '../mcp';
import type { SessionId } from './common';
import { optional, type Optional } from '@eccentric-agent/utils';

/** The registry of live sessions. It stores the `AgentInstance` pair the
 *  agent factory built — the pairing lives where it is created, so consumers
 *  pick the half they need instead of the session carrying an agent
 *  back-reference. */
// TODO: Add local session loading
export class SessionManager {
  private readonly _instances = new Map<SessionId, AgentInstance>();
  private readonly _agentInstanceFactory: AgentInstanceFactory;

  constructor(factory: AgentInstanceFactory) {
    this._agentInstanceFactory = factory;
  }

  public create(props: {
    cwd: string;
    mcpServers?: SessionMcpServer[];
    sessionId?: SessionId;
    lifetimeController?: AbortController;
    gitIgnore?: Set<string>;
  }): AgentInstance {
    const {
      cwd,
      mcpServers,
      sessionId,
      gitIgnore,
      lifetimeController = new AbortController(),
    } = props;

    // The factory builds the agent and, with it, the session that owns the
    // lifetime controller and the per-session emitter.
    if (isNotNil(sessionId) && this._instances.has(sessionId)) {
      throw new Error(
        `Session id "${sessionId}" is already registered; the agent factory returned a duplicate id.`
      );
    }

    const instance = this._agentInstanceFactory({
      cwd,
      lifetimeController,
      mcpServers,
      sessionId,
      gitIgnore,
    });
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
  public async terminateSession(sessionId: SessionId): Promise<void> {
    const instance = this._instances.get(sessionId);
    if (!instance) return;

    instance.session.lifetimeController.abort();
    await instance.stop();
    this._instances.delete(sessionId);
  }

  /** Tears every session down once the client connection is gone. */
  public async terminateAllSessions(): Promise<void> {
    await Promise.all(
      this._instances.values().map(instance => {
        instance.session.lifetimeController.abort();
        return instance.stop();
      })
    );
    this._instances.clear();
  }
}

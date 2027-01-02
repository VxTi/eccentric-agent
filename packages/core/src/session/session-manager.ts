import { isNil, isNotNil } from '@vxti/typed';
import type { AgentInstance, AgentInstanceFactory } from '../agent-instance';
import { GlobalLogger, type ILogger } from '../logger';
import type { SessionMcpServer } from '../mcp';
import type { SessionId } from './common';
import { type FilePath, optional, type Optional } from '@eccentric-agent/utils';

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
    cwd: FilePath;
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
   *  sessionId leaves the registry unchanged. The teardown is best-effort:
   *  a failed `stop()` is logged, never rethrown past a caller that cannot
   *  meaningfully retry it. */
  public async terminateSession(sessionId: SessionId): Promise<void> {
    const instance = this._instances.get(sessionId);
    if (!instance) return;

    // The registry entry goes first: whatever `stop()` reports, a torn-down
    // session must not stay registered.
    this._instances.delete(sessionId);
    instance.session.lifetimeController.abort();
    await instance
      .stop()
      .catch(error => logTeardownFailure(instance.logger, error));
  }

  /** Tears every session down once the client connection is gone. Every
   *  teardown is attempted even when one fails (allSettled semantics) and the
   *  registry is always cleared; each failure is logged through its instance
   *  instead of rejecting a sweep the caller treats as best-effort cleanup. */
  public async terminateAllSessions(): Promise<void> {
    const teardowns = this._instances.values().map(instance => {
      instance.session.lifetimeController.abort();
      // The rejection is captured into the outcome rather than propagated, so
      // one failing teardown cannot abort the rest or reject the sweep.
      return instance.stop().then(
        (): SessionTeardownOutcome => ({ instance, failure: optional() }),
        (failure: unknown): SessionTeardownOutcome => ({
          instance,
          failure: optional(failure),
        })
      );
    });

    const outcomes = await Promise.all(teardowns);
    this._instances.clear();

    outcomes.forEach(({ instance, failure }) => {
      if (failure.hasValue()) {
        logTeardownFailure(instance.logger, failure.value());
      }
    });
  }
}

interface SessionTeardownOutcome {
  readonly instance: AgentInstance;
  readonly failure: Optional<unknown>;
}

function logTeardownFailure(logger: ILogger | undefined, error: unknown): void {
  // The session log is the record a user can find; the global log is the
  // fallback for an instance torn down without its logger.
  if (isNil(logger)) {
    GlobalLogger.log('failed to stop session', { error });
    return;
  }
  logger.log('failed to stop session', { error });
}

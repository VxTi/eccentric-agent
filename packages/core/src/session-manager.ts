import { optional, type Optional } from '@eccentric-agent/utils';
import { Agent } from './agent';
import type { SessionMcpServer } from './mcp/registry';

export type AgentFactory = (props: {
  cwd: string;
  signal: AbortSignal;
  mcpServers?: SessionMcpServer[];
}) => Agent;

/** Per-session state around one agent instance. */
export class Session {
  public readonly agent: Agent;
  /** Aborted only on teardown, never by a turn cancel. */
  public readonly lifetimeController: AbortController;
  private readonly _pendingTurns = new Set<AbortController>();
  private _turnChain: Promise<unknown> = Promise.resolve();

  public get sessionId(): string {
    return this.agent.sessionId;
  }

  /** Whether a turn is queued or running; queued turns have not started, so
   *  this reports pending foreground work, not necessarily running work. */
  public get hasPendingTurns(): boolean {
    return this._pendingTurns.size > 0;
  }

  constructor({
    agent,
    lifetimeController,
  }: {
    agent: Agent;
    lifetimeController: AbortController;
  }) {
    this.agent = agent;
    this.lifetimeController = lifetimeController;
  }

  /** Serializes a turn behind the session's live turn chain; concurrent turns
   *  never interleave and a failing turn does not break the chain. Awaiting
   *  the returned promise implies the turn is no longer pending. */
  public enqueueTurn<T>(
    work: (turn: AbortController) => Promise<T>
  ): Promise<T> {
    const turn = new AbortController();
    this._pendingTurns.add(turn);
    const run = this._turnChain.then(() => work(turn));
    // Keep the chain alive even when a turn fails, so later turns still run.
    this._turnChain = run.catch(() => undefined);
    return run.finally(() => this._pendingTurns.delete(turn));
  }

  /** Interrupts every live turn, queued ones included; a turn sent after the
   *  interrupt ran is untouched and starts a fresh turn. */
  public interruptTurns(): void {
    this._pendingTurns.forEach(turn => turn.abort());
  }
}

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
    const session = new Session({
      agent,
      lifetimeController: controller,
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

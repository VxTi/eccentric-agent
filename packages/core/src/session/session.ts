import { createSessionId, type SessionId } from './common';

interface SessionProps {
  sessionId?: SessionId;
  lifetimeController?: AbortController;
}

/** One conversation's identity and lifetime: a stable `id` its emissions are
 *  keyed under, a `lifetimeController` aborted only on teardown, a `logger`,
 *  the per-session `eventEmitter`, and the queue that serializes the
 *  session's turns. The agent driving the turns lives beside it in the
 *  `AgentInstance` pair, not here. */
export class Session {
  public readonly lifetimeController: AbortController;
  public readonly id: SessionId;

  private readonly _pendingTurns = new Set<AbortController>();
  private _turnChain: Promise<unknown> = Promise.resolve();

  constructor({ lifetimeController, sessionId }: SessionProps) {
    this.id = createSessionId(sessionId);
    this.lifetimeController = lifetimeController ?? new AbortController();
    // Teardown ends the session's work: turns still queued or running when
    // the lifetime signal aborts are interrupted, exactly as `session/cancel`
    // interrupts them, so no turn outlives its session.
    this.lifetimeController.signal.addEventListener(
      'abort',
      () => this.interruptTurns(),
      { once: true }
    );
  }

  /** Whether a turn is queued or running; queued turns have not started, so
   *  this reports pending foreground work, not necessarily running work. */
  public get hasPendingTurns(): boolean {
    return this._pendingTurns.size > 0;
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

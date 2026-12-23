import type { Logger } from '../logger';
import type { Agent } from '../agent';
import {
  createSessionEventEmitter,
  type SessionEventEmitter,
} from './session-event-emitter';
import { v7 as uuid } from 'uuid';

interface SessionProps {
  sessionId?: string;
  logger: Logger;
  agent: Agent;
  lifetimeController: AbortController;
}

/** Per-session state around one agent instance. */
export class Session {
  /** Aborted only on teardown, never by a turn cancel. */
  public readonly lifetimeController: AbortController;
  public readonly agent: Agent;
  public readonly logger: Logger;
  public readonly eventEmitter: SessionEventEmitter;

  public readonly id: string;

  private readonly _pendingTurns = new Set<AbortController>();
  private _turnChain: Promise<unknown> = Promise.resolve();

  constructor({ agent, lifetimeController, sessionId, logger }: SessionProps) {
    this.id = sessionId ?? uuid();
    this.agent = agent;
    this.lifetimeController = lifetimeController;
    this.logger = logger;
    this.eventEmitter = createSessionEventEmitter(this.id);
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

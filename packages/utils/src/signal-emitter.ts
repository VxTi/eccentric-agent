import type { Fn } from './types/common';
import { EventEmitter } from 'node:events';
import { type DisposableFn, toDisposable } from './disposable';

/** An `EventEmitter` whose `listen` subscriptions can be cancelled through an
 *  `AbortSignal`, so one `abort()` tears down every listener registered
 *  through it instead of one `off` call per event. */
export class SignalEmitter<
  TEventMap extends Record<keyof TEventMap, any[]>,
> extends EventEmitter<TEventMap> {
  public listen<K extends keyof TEventMap & string>(
    event: K,
    listener: Fn<TEventMap[K], any>,
    signal?: AbortSignal
  ): DisposableFn {
    this.on(event, listener as Fn);
    const detach: Fn = () => this.off(event, listener as Fn);
    signal?.addEventListener('abort', detach, { once: true });
    return toDisposable(detach);
  }
}

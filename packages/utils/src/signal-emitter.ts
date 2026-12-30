import type { Fn } from './types/common';
import { EventEmitter } from 'node:events';
import { type DisposableFn, toDisposable } from './control-flow/disposable';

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
    // An already-aborted signal never fires `abort`, so subscribing here
    // would leak the listener with no way to detach it.
    if (signal?.aborted) return toDisposable(() => {});

    this.on(event, listener as Fn);
    const detach: Fn = () => {
      // Keep the abort listener from holding this emitter and listener alive
      // when the subscription is torn down by hand instead of by abort.
      signal?.removeEventListener('abort', detach);
      this.off(event, listener as Fn);
    };
    signal?.addEventListener('abort', detach, { once: true });
    return toDisposable(detach);
  }
}

import type { Fn } from './types/common';

export type CleanupFn = Fn;
export type DisposableFn = CleanupFn & Disposable;

/** Wraps a detach function so it can also be consumed with `using` or a
 *  `DisposableStack`, in addition to being called directly. */
export function toDisposable(teardown: CleanupFn): DisposableFn {
  return Object.assign(teardown, { [Symbol.dispose]: teardown });
}

export interface Closable {
  readonly signal: AbortSignal;
  close(reason?: unknown): unknown;
}

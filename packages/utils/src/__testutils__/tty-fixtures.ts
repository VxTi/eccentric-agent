import { toDisposable, type DisposableFn } from '../control-flow/disposable';

/** Forces `process.stdout.isTTY` to true for the lifetime of the disposable. */
export function useMockTTY(): DisposableFn {
  const saved = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
  Object.defineProperty(process.stdout, 'isTTY', {
    value: true,
    configurable: true,
  });

  return toDisposable(() => {
    if (saved) {
      Object.defineProperty(process.stdout, 'isTTY', saved);
    } else {
      delete (process.stdout as { isTTY?: boolean }).isTTY;
    }
  });
}

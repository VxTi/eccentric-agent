import { isNil } from '@vxti/typed';

// Deltas flush at most once per frame; matches the `maxFps: 60` Ink render cap in main.tsx.
export const FRAME_INTERVAL_MS = Math.ceil(1000 / 60);

interface CoalescerOptions<T> {
  intervalMs: number;
  empty: T;
  merge: (accumulated: T, next: T) => T;
  flush: (batch: T) => void;
}

export function createCoalescer<T>({
  intervalMs,
  empty,
  merge,
  flush,
}: CoalescerOptions<T>): (value: T) => void {
  let accumulated = empty;
  let timer: ReturnType<typeof setTimeout> | undefined;

  return value => {
    accumulated = merge(accumulated, value);

    if (isNil(timer)) {
      timer = setTimeout(() => {
        const batch = accumulated;
        accumulated = empty;
        timer = undefined;
        flush(batch);
      }, intervalMs);
    }
  };
}

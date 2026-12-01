import { isNil } from '@vxti/typed';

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

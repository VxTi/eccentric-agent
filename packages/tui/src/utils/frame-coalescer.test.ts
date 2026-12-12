import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCoalescer } from './frame-coalescer';

const INTERVAL_MS = 17;

describe('createCoalescer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('flushes nothing before the interval elapses', () => {
    const flush = vi.fn();
    const push = createCoalescer({
      intervalMs: INTERVAL_MS,
      empty: 0,
      merge: (sum, next) => sum + next,
      flush,
    });

    push(1);
    vi.advanceTimersByTime(INTERVAL_MS - 1);

    expect(flush).not.toHaveBeenCalled();
  });

  it('flushes the merged values once after the interval', () => {
    const flush = vi.fn();
    const push = createCoalescer({
      intervalMs: INTERVAL_MS,
      empty: 0,
      merge: (sum, next) => sum + next,
      flush,
    });

    push(1);
    push(2);
    push(3);
    vi.advanceTimersByTime(INTERVAL_MS);

    expect(flush).toHaveBeenCalledOnce();
    expect(flush).toHaveBeenCalledWith(6);
  });

  it('starts a fresh batch after each flush', () => {
    const flush = vi.fn();
    const push = createCoalescer({
      intervalMs: INTERVAL_MS,
      empty: 0,
      merge: (sum, next) => sum + next,
      flush,
    });

    push(2);
    vi.advanceTimersByTime(INTERVAL_MS);
    push(5);
    vi.advanceTimersByTime(INTERVAL_MS);

    expect(flush).toHaveBeenNthCalledWith(1, 2);
    expect(flush).toHaveBeenNthCalledWith(2, 5);
  });
});

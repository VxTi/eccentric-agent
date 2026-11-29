import { afterEach, describe, expect, it, vi } from 'vitest';
import { sleepFor } from './async-util';

afterEach(() => {
  vi.useRealTimers();
});

describe('sleepFor', () => {
  it('resolves after the requested delay', async () => {
    vi.useFakeTimers();
    const sleep = sleepFor(1_000);
    vi.advanceTimersByTime(1_000);
    await expect(sleep).resolves.toBeUndefined();
  });

  it('resolves when the signal never aborts', async () => {
    vi.useFakeTimers();
    const sleep = sleepFor(1_000, new AbortController().signal);
    vi.advanceTimersByTime(1_000);
    await expect(sleep).resolves.toBeUndefined();
  });

  it('rejects when the signal aborts during the delay', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const sleep = sleepFor(1_000, controller.signal);
    controller.abort();
    await expect(sleep).rejects.toMatchInlineSnapshot(
      `[AbortError: This operation was aborted]`
    );
  });

  it('rejects immediately when the signal is already aborted', async () => {
    await expect(
      sleepFor(1_000, AbortSignal.abort())
    ).rejects.toMatchInlineSnapshot(`[AbortError: This operation was aborted]`);
  });

  it('clears the timer when the signal aborts', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const sleep = sleepFor(1_000, controller.signal);
    controller.abort();
    await sleep.catch((error: unknown) => error);
    expect(vi.getTimerCount()).toBe(0);
  });
});

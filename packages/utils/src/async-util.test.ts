import { afterEach, describe, expect, it, vi } from 'vitest';
import { runInterval, sleepFor } from './async-util';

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

describe('runInterval', () => {
  it('runs the task once per interval tick', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    let runs = 0;
    const interval = runInterval({
      task: () => {
        runs += 1;
      },
      intervalMs: 1_000,
      signal: controller.signal,
    });

    await vi.advanceTimersByTimeAsync(3_000);
    expect(runs).toBe(3);

    controller.abort();
    await expect(interval).rejects.toMatchInlineSnapshot(
      `[AbortError: This operation was aborted]`
    );
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps running while the task is awaited before the next tick', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const completionOrder: string[] = [];
    const interval = runInterval({
      task: async () => {
        await Promise.resolve();
        completionOrder.push('tick');
      },
      intervalMs: 1_000,
      signal: controller.signal,
    });

    await vi.advanceTimersByTimeAsync(2_000);
    expect(completionOrder).toEqual(['tick', 'tick']);

    controller.abort();
    await interval.catch((error: unknown) => error);
  });

  it('rejects immediately when the signal is already aborted', async () => {
    await expect(
      runInterval({
        task: () => undefined,
        intervalMs: 1_000,
        signal: AbortSignal.abort(),
      })
    ).rejects.toMatchInlineSnapshot(`[AbortError: This operation was aborted]`);
  });
});

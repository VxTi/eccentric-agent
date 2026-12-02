import { isNil, isNotNil } from '@vxti/typed';

export function sleepFor(ms: number, signal?: AbortSignal): Promise<void> {
  if (isNil(signal)) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortErrorOf(signal));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(abortErrorOf(signal));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export interface RunIntervalParams {
  task: () => Promise<void> | void;
  intervalMs: number;
  signal?: AbortSignal;
}

export async function runInterval({
  task,
  intervalMs,
  signal,
}: RunIntervalParams): Promise<void> {
  if (isNotNil(signal) && signal.aborted) throw abortErrorOf(signal);
  for (;;) {
    await sleepFor(intervalMs, signal);
    await task();
  }
}

function abortErrorOf(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  if (reason instanceof Error) return reason;
  return new Error('Aborted');
}

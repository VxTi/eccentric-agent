export interface Abortable {
  get signal(): AbortSignal;
  abort(reason?: unknown): unknown;
  isAborted(): boolean;
  reset(): void;
}

export function createAbortable(): Abortable {
  let controller = new AbortController();

  return {
    get signal(): AbortSignal {
      return controller.signal;
    },
    abort(reason?: unknown) {
      controller.abort(reason);
    },
    isAborted(): boolean {
      return controller.signal.aborted;
    },
    reset(): void {
      controller.abort();
      controller = new AbortController();
    },
  };
}

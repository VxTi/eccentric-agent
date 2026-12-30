import type { MaybePromise } from '@vxti/typed';

export type ErrorResult<T = undefined> = {
  ok: false;
  data?: never;
  error: T;
};
export type SuccessResult<T> = {
  ok: true;
  data: T;
  error?: never;
};

export type Result<Success, Error = string> =
  | SuccessResult<Success>
  | ErrorResult<Error>;

export type AsyncResult<Success, Error = string> = Promise<
  Result<Success, Error>
>;

export function extractErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export const Result = {
  Ok: <T = undefined>(data: T): SuccessResult<T> => ({ ok: true, data }),
  Error: <T>(error: T): ErrorResult<T> => ({ ok: false, error }),

  trySafe: async <TRes extends Result<any>>(
    callback: () => MaybePromise<TRes>
  ): Promise<TRes> => {
    try {
      return await callback();
    } catch (err) {
      const message = extractErrorMessage(err);
      return Result.Error(message) as TRes;
    }
  },
};

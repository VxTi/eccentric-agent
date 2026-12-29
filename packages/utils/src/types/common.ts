export type EventCleanupFn = (() => void) & Disposable;

export type MakeOptional<In extends object, Fields extends keyof In> = Omit<
  In,
  Fields
> &
  Partial<Pick<In, Fields>>;

export type PromiseResult<T> = T extends Promise<infer F> ? F : never;

export type Fn<TArg extends any[] = any[], TRet = void> = (
  ...params: TArg
) => TRet;

export type AsyncFn<TArg extends any[] = any[], TRet = void> = Fn<
  TArg,
  Promise<TRet>
>;

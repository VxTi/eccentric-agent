import { isObject } from 'lodash-es';

export interface Optional<T> {
  hasValue(): this is ValidatedOptional<T>;
  // Always present, but requires `hasValue` check
  value?(): T;
}

interface ValidatedOptional<T> extends Optional<T> {
  value(): T;
}

export type AsyncOptional<T> = Promise<Optional<T>>;

type UnwrappedOptional<T> =
  T extends Optional<infer U> ? UnwrappedOptional<U> : T;

export function optional<T>(value?: T): Optional<T> {
  return {
    hasValue: (): this is ValidatedOptional<T> => value !== undefined,
    value: () => {
      if (value === undefined) throw new Error('Optional value is undefined');
      return value;
    },
  };
}

export function wrapOptional<T>(fn: () => T | undefined): Optional<T> {
  return optional(fn());
}

// Does not reject ; merely returns `undefined` if promise rejects
export async function wrapOptionalAsync<T>(
  fn: () => Promise<T | undefined>
): AsyncOptional<UnwrappedOptional<T>> {
  try {
    const result: T | undefined = await fn();
    return optional(unwrapOptional(result));
  } catch {
    return optional();
  }
}

export function filterOptionalValues<T>(
  input: Optional<T>[]
): UnwrappedOptional<T>[] {
  return input.filter(opt => opt.hasValue()).map(opt => opt.value()) as never;
}

export function unwrapOptional<T>(
  input: T | Optional<T>
): UnwrappedOptional<T> {
  if (isOptional(input)) {
    const value = input.hasValue() ? input.value() : undefined;
    return unwrapOptional(value as never);
  }

  return input as never;
}

export function isOptional(input: unknown): input is Optional<any> {
  return isObject(input) && 'hasValue' in input;
}

import { describe, expect, it } from 'vitest';
import { optional, wrapOptional } from './optional';

describe('optional', () => {
  it('is empty when created without a value', () => {
    const result = optional<number>();

    expect(result.hasValue()).toBe(false);
    expect(() => result.value()).toThrow('Optional value is undefined');
  });

  it('is empty when created with undefined', () => {
    const result = optional<number>(undefined);

    expect(result.hasValue()).toBe(false);
    expect(() => result.value()).toThrow('Optional value is undefined');
  });

  it('holds the provided value', () => {
    const result = optional(3);

    expect(result.hasValue()).toBe(true);
    expect(result.value()).toBe(3);
  });

  it('holds falsy values other than undefined', () => {
    const result = optional(0);

    expect(result.hasValue()).toBe(true);
    expect(result.value()).toBe(0);
  });
});

describe('wrapOptional', () => {
  it('wraps the value returned by the callback', () => {
    const result = wrapOptional(() => 3);

    expect(result.hasValue()).toBe(true);
    expect(result.value()).toBe(3);
  });

  it('is empty when the callback returns undefined', () => {
    const result = wrapOptional<number>(() => undefined);

    expect(result.hasValue()).toBe(false);
    expect(() => result.value()).toThrow('Optional value is undefined');
  });

  it('propagates errors thrown by the callback', () => {
    expect(() =>
      wrapOptional(() => {
        throw new Error('boom');
      })
    ).toThrow('boom');
  });
});

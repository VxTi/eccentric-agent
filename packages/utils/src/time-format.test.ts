import { describe, expect, it } from 'vitest';

import { TimeFormat, TimeScale } from './time-format';

describe('TimeFormat.toString', () => {
  it.each`
    input           | scale                      | expected
    ${0}            | ${TimeScale.MILLI_SECONDS} | ${'0s'}
    ${500}          | ${TimeScale.NANO_SECONDS}  | ${'500ns'}
    ${1}            | ${TimeScale.MICRO_SECONDS} | ${'1µs'}
    ${1500}         | ${TimeScale.MICRO_SECONDS} | ${'1.5ms'}
    ${1234}         | ${TimeScale.MICRO_SECONDS} | ${'1.234ms'}
    ${100}          | ${TimeScale.MILLI_SECONDS} | ${'100ms'}
    ${800}          | ${TimeScale.MILLI_SECONDS} | ${'800ms'}
    ${1500}         | ${TimeScale.MILLI_SECONDS} | ${'1.5s'}
    ${1}            | ${TimeScale.SECONDS}       | ${'1s'}
    ${80}           | ${TimeScale.SECONDS}       | ${'1m20s'}
    ${80.5}         | ${TimeScale.SECONDS}       | ${'1m20.5s'}
    ${3661}         | ${TimeScale.SECONDS}       | ${'1h1m1s'}
    ${86400}        | ${TimeScale.SECONDS}       | ${'1d'}
    ${90061}        | ${TimeScale.SECONDS}       | ${'1d1h1m1s'}
    ${90061.5}      | ${TimeScale.SECONDS}       | ${'1d1h1m1.5s'}
    ${1.5}          | ${TimeScale.SECONDS}       | ${'1.5s'}
    ${80.000000123} | ${TimeScale.SECONDS}       | ${'1m20.000000123s'}
    ${-80}          | ${TimeScale.SECONDS}       | ${'-1m20s'}
    ${-100}         | ${TimeScale.MILLI_SECONDS} | ${'-100ms'}
  `(
    'formats $input $scale as "$expected"',
    ({
      input,
      scale,
      expected,
    }: {
      input: number;
      scale: TimeScale;
      expected: string;
    }) => {
      expect(new TimeFormat(input, scale).toString()).toBe(expected);
    }
  );

  it('defaults to millisecond scale', () => {
    expect(new TimeFormat(1500).toString()).toBe('1.5s');
    expect(new TimeFormat(100).toString()).toBe('100ms');
  });
});

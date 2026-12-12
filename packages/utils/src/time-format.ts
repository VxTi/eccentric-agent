export enum TimeScale {
  NANO_SECONDS = 0,
  MICRO_SECONDS = 3,
  MILLI_SECONDS = 6,
  SECONDS = 9,
}

const NANO = 1;
const MICRO = 1e3;
const MILLI = 1e6;
const SECOND = 1e9;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const SUB_SECOND_UNITS: ReadonlyArray<[string, number]> = [
  ['ms', MILLI],
  ['µs', MICRO],
  ['ns', NANO],
];

const LARGER_UNITS: ReadonlyArray<[string, number]> = [
  ['d', DAY],
  ['h', HOUR],
  ['m', MINUTE],
];

function trimTrailingZeros(formatted: string): string {
  return formatted.includes('.')
    ? formatted.replace(/0+$/, '').replace(/\.$/, '')
    : formatted;
}

function formatScaled(value: number, divisor: number): string {
  return trimTrailingZeros((value / divisor).toFixed(9));
}

export class TimeFormat {
  // Time value since EPOCH, in nanoseconds
  private readonly value: number;

  constructor(input: number, scale: TimeScale = TimeScale.MILLI_SECONDS) {
    this.value = input * 10 ** scale;
  }

  public toString(): string {
    if (this.value === 0) return '0s';
    if (this.value < 0)
      return `-${new TimeFormat(-this.value, TimeScale.NANO_SECONDS).toString()}`;

    const nanos = this.value;
    if (nanos < SECOND) {
      const [suffix, divisor] = SUB_SECOND_UNITS.find(
        ([, divisor]) => nanos >= divisor
      ) ?? ['ns', NANO];
      return `${formatScaled(nanos, divisor)}${suffix}`;
    }

    const parts: string[] = [];
    let remainder = nanos;
    for (const [suffix, divisor] of LARGER_UNITS) {
      const whole = Math.floor(remainder / divisor);
      if (whole > 0) {
        parts.push(`${whole}${suffix}`);
        remainder -= whole * divisor;
      }
    }

    const wholeSeconds = Math.floor(remainder / SECOND);
    const fraction = remainder % SECOND;
    if (wholeSeconds > 0 || fraction > 0) {
      let seconds = wholeSeconds > 0 ? `${wholeSeconds}` : '0';
      if (fraction > 0)
        seconds += `.${formatScaled(fraction, SECOND).slice(2)}`;
      parts.push(`${seconds}s`);
    }

    return parts.join('');
  }

  public static format(input: number, scale: TimeScale): string {
    return new TimeFormat(input, scale).toString();
  }
}

import { describe, expect, it } from 'vitest';
import {
  formatBytes,
  formatPercentageSymbol,
  formatTokenCount,
  Position,
  ellipsize,
  levenshteinDistance,
} from './string-utils';

describe('string ellipsizing', () => {
  it('should ellipsize strings in the start correctly', () => {
    expect(ellipsize('some lengthy string', 8, Position.START)).toEqual(
      '...tring'
    );
  });

  it('shoud ellipsize strings in the middle correctly', () => {
    const result = ellipsize('some lengthy string', 8, Position.MIDDLE);
    expect(result).toEqual('some...g');
    expect(result.length).toEqual(8);
  });

  it('should ellipsize strings at the end correctly', () => {
    const result = ellipsize('some lengthy string', 8, Position.END);

    expect(result).toEqual('some ...');
    expect(result.length).toEqual(8);
  });
});

describe('levenshteinDistance', () => {
  it('counts single-character edits', () => {
    expect(levenshteinDistance('kitten', 'sitting')).toBe(3);
    expect(levenshteinDistance('', 'abc')).toBe(3);
    expect(levenshteinDistance('abc', '')).toBe(3);
    expect(levenshteinDistance('same', 'same')).toBe(0);
  });

  it('is symmetric', () => {
    expect(levenshteinDistance('flaw', 'lawn')).toBe(
      levenshteinDistance('lawn', 'flaw')
    );
  });
});

describe('formatBytes', () => {
  it.each`
    bytes         | formatted
    ${10}         | ${'10 bytes'}
    ${3000}       | ${'2.9KB'}
    ${21000}      | ${'20.5KB'}
    ${544454}     | ${'531.7KB'}
    ${1304000}    | ${'1.2MB'}
    ${23040000}   | ${'22.0MB'}
    ${344404000}  | ${'328.4MB'}
    ${6664404000} | ${'6.2GB'}
  `(
    'should format $bytes into $formatted',
    ({ bytes, formatted }: { bytes: number; formatted: string }) => {
      expect(formatBytes(bytes)).toEqual(formatted);
    }
  );
});

describe('formatTokenCount', () => {
  it.each`
    count    | formatted
    ${10}    | ${'10'}
    ${1000}  | ${'1K'}
    ${1100}  | ${'1.1K'}
    ${5600}  | ${'5.6K'}
    ${12400} | ${'12K'}
  `(
    'should format token counts correctly',
    ({ count, formatted }: { count: number; formatted: string }) => {
      expect(formatTokenCount(count)).toEqual(formatted);
    }
  );
});

describe('formatPercentageSymbol', () => {
  it.each`
    percentage | symbol
    ${10}      | ${'○'}
    ${20}      | ${'○'}
    ${24}      | ${'○'}
    ${25}      | ${'◔'}
    ${30}      | ${'◔'}
    ${40}      | ${'◔'}
    ${45}      | ${'◔'}
    ${50}      | ${'◑'}
    ${60}      | ${'◑'}
    ${70}      | ${'◑'}
    ${74}      | ${'◑'}
    ${75}      | ${'◕'}
    ${80}      | ${'◕'}
    ${90}      | ${'◕'}
    ${99}      | ${'●'}
    ${100}     | ${'●'}
  `(
    'should produce symbol $symbol from $percentage%',
    ({ symbol, percentage }: { symbol: string; percentage: number }) => {
      expect(formatPercentageSymbol(percentage)).toEqual(symbol);
    }
  );
});

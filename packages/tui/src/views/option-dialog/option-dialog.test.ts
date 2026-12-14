import { describe, expect, it } from 'vitest';
import type { InputOption } from '@eccentric-agent/core';
import { filterByLabelMatch } from '@eccentric-agent/utils';
import { getVisibleOptionRowCount } from './common';

describe('getVisibleOptionRowCount', () => {
  it('caps the visible rows at the maximum', () => {
    expect(getVisibleOptionRowCount(50, 2)).toBe(14);
  });

  it('scales down with the viewport and heading height', () => {
    expect(getVisibleOptionRowCount(30, 6)).toBe(12);
  });

  it('never shows fewer than the minimum rows', () => {
    expect(getVisibleOptionRowCount(20, 6)).toBe(6);
    expect(getVisibleOptionRowCount(8, 6)).toBe(6);
  });

  it('shrinks the window by the reserved rows', () => {
    expect(getVisibleOptionRowCount(50, 2, 2)).toBe(12);
  });
});

describe('filterByLabelMatch', () => {
  const options: InputOption<number>[] = [
    { label: 'Claude Sonnet', value: 1 },
    { label: 'GPT-5', value: 2 },
  ];

  it('returns the same array contents for an empty query', () => {
    expect(filterByLabelMatch(options, option => option.label, '')).toEqual(
      options
    );
  });

  it('matches case-insensitively on a substring of the label', () => {
    expect(filterByLabelMatch(options, option => option.label, 'sonn')).toEqual(
      [{ label: 'Claude Sonnet', value: 1 }]
    );
  });

  it('returns an empty array when nothing matches', () => {
    expect(
      filterByLabelMatch(options, option => option.label, 'llama')
    ).toEqual([]);
  });

  it('preserves the original option object references', () => {
    const result = filterByLabelMatch(options, option => option.label, 'sonn');
    expect(result[0]).toBe(options[0]);
  });

  it('matches a one-edit typo of a label word', () => {
    expect(
      filterByLabelMatch(options, option => option.label, 'sonet')
    ).toEqual([{ label: 'Claude Sonnet', value: 1 }]);
  });

  it('matches every query token fuzzily against the label words', () => {
    expect(
      filterByLabelMatch(options, option => option.label, 'clade sonet')
    ).toEqual([{ label: 'Claude Sonnet', value: 1 }]);
  });

  it('rejects tokens beyond the edit tolerance', () => {
    expect(
      filterByLabelMatch(options, option => option.label, 'gemma')
    ).toEqual([]);
  });

  it('matches a token that skips letters of a label word (Tnsx → TensorX)', () => {
    const tensorOptions: InputOption<number>[] = [
      { label: 'TensorX', value: 7 },
    ];
    expect(
      filterByLabelMatch(tensorOptions, option => option.label, 'Tnsx')
    ).toEqual([{ label: 'TensorX', value: 7 }]);
  });

  it('matches a token that spans a gap inside a label word (Tensx → TensorX)', () => {
    const tensorOptions: InputOption<number>[] = [
      { label: 'TensorX', value: 7 },
    ];
    expect(
      filterByLabelMatch(tensorOptions, option => option.label, 'TensX')
    ).toEqual([{ label: 'TensorX', value: 7 }]);
  });

  it('rejects a token whose letters appear out of order', () => {
    const tensorOptions: InputOption<number>[] = [
      { label: 'TensorX', value: 7 },
    ];
    expect(
      filterByLabelMatch(tensorOptions, option => option.label, 'Xt')
    ).toEqual([]);
  });
});

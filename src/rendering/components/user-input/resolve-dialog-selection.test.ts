import { describe, expect, it } from 'vitest';
import { FREE_TEXT_INPUT_ID } from '../../../lib/events/events';
import { resolveDialogSelection } from './resolve-dialog-selection';

const OPTIONS = [
  { value: 'a', label: 'Option A' },
  { value: 'b', label: 'Option B' },
  { value: 'c', label: 'Option C', disabled: true },
];
const ALLOW_TEXT = true;

function selection({
  highlighted = 0,
  active = new Map<number, boolean>(),
  textInput = '',
  allowTextInput = ALLOW_TEXT,
}: {
  highlighted?: number;
  active?: Map<number, boolean>;
  textInput?: string;
  allowTextInput?: boolean;
}) {
  return resolveDialogSelection({
    options: OPTIONS,
    allowTextInput,
    activeIndices: active,
    highlightedIndex: highlighted,
    textInput,
  });
}

describe('resolveDialogSelection', () => {
  it('returns the highlighted option when nothing is toggled', () => {
    const result = selection({ highlighted: 1 });

    expect(result.hasValue()).toBe(true);
    expect(result.value()).toEqual([{ value: 'b', label: 'Option B' }]);
  });

  it('prefers toggled entries over the highlighted row', () => {
    const result = selection({ highlighted: 0, active: new Map([[1, true]]) });

    expect(result.hasValue()).toBe(true);
    expect(result.value()).toEqual([{ value: 'b', label: 'Option B' }]);
  });

  it('ignores disabled options', () => {
    expect(selection({ highlighted: 2 }).hasValue()).toBe(false);
  });

  it('keeps toggled disabled options out of the selection', () => {
    const result = selection({
      active: new Map([
        [2, true],
        [0, true],
      ]),
    });

    expect(result.hasValue()).toBe(true);
    expect(result.value()).toEqual([{ value: 'a', label: 'Option A' }]);
  });

  it('submits typed text when the free-text row is highlighted', () => {
    const result = selection({
      highlighted: OPTIONS.length,
      textInput: 'go left',
    });

    expect(result.hasValue()).toBe(true);
    expect(result.value()).toEqual([
      { value: FREE_TEXT_INPUT_ID, label: 'go left' },
    ]);
  });

  it('submits typed text when the free-text row is toggled on', () => {
    const result = selection({
      active: new Map([[OPTIONS.length, true]]),
      textInput: 'go left',
    });

    expect(result.hasValue()).toBe(true);
    expect(result.value()).toEqual([
      { value: FREE_TEXT_INPUT_ID, label: 'go left' },
    ]);
  });

  it('never submits the free-text row without text', () => {
    expect(selection({ highlighted: OPTIONS.length }).hasValue()).toBe(false);
    expect(
      selection({ active: new Map([[OPTIONS.length, true]]) }).hasValue()
    ).toBe(false);
  });

  it('drops the free-text row from a mixed multi-selection', () => {
    const result = selection({
      active: new Map([
        [0, true],
        [OPTIONS.length, true],
      ]),
      textInput: 'go left',
    });

    expect(result.hasValue()).toBe(true);
    expect(result.value()).toEqual([{ value: 'a', label: 'Option A' }]);
  });
});

import type { Key } from 'ink';
import { describe, expect, it } from 'vitest';
import { handleTextInputKey } from './input-field';

const key = (overrides: Partial<Key> = {}): Key =>
  ({
    upArrow: false,
    downArrow: false,
    leftArrow: false,
    rightArrow: false,
    pageDown: false,
    pageUp: false,
    return: false,
    escape: false,
    ctrl: false,
    shift: false,
    tab: false,
    backspace: false,
    delete: false,
    meta: false,
    super: false,
    home: false,
    end: false,
    ...overrides,
  }) as Key;

describe('handleTextInputKey', () => {
  it('inserts a character at the cursor in the middle', () => {
    const result = handleTextInputKey('ab', 1, 'X', key());
    expect.assert(result.hasValue());
    expect(result.value()).toEqual({ value: 'aXb', offset: 2 });
  });

  it('inserts a multi-character chunk at the cursor (paste burst)', () => {
    const result = handleTextInputKey('ab', 1, 'XY', key());
    expect.assert(result.hasValue());
    expect(result.value()).toEqual({ value: 'aXYb', offset: 3 });
  });

  it('folds a chunk up to an embedded return without clearing the line', () => {
    const result = handleTextInputKey('he', 2, 'ab\rcd', key());
    expect.assert(result.hasValue());
    expect(result.value()).toEqual({ value: 'heab', offset: 4 });
  });

  it('leaves a chunk holding only an embedded return unclaimed', () => {
    expect(handleTextInputKey('hi', 2, '\r', key()).hasValue()).toBe(false);
  });

  it('inserts a chunk with an embedded newline verbatim', () => {
    const result = handleTextInputKey('', 0, 'ab\ncd', key());
    expect.assert(result.hasValue());
    expect(result.value()).toEqual({ value: 'ab\ncd', offset: 5 });
  });

  it('inserts a space', () => {
    const result = handleTextInputKey('ab', 1, ' ', key());
    expect.assert(result.hasValue());
    expect(result.value()).toEqual({ value: 'a b', offset: 2 });
  });

  it('moves the offset left without changing the value', () => {
    const result = handleTextInputKey('ab', 1, '', key({ leftArrow: true }));
    expect.assert(result.hasValue());
    expect(result.value()).toEqual({ offset: 0 });
  });

  it('moves the offset right without changing the value', () => {
    const result = handleTextInputKey('ab', 1, '', key({ rightArrow: true }));
    expect.assert(result.hasValue());
    expect(result.value()).toEqual({ offset: 2 });
  });

  it('clamps a left move at the start', () => {
    const result = handleTextInputKey('ab', 0, '', key({ leftArrow: true }));
    expect.assert(result.hasValue());
    expect(result.value()).toEqual({ offset: 0 });
  });

  it('clamps a right move at the end', () => {
    const result = handleTextInputKey('ab', 2, '', key({ rightArrow: true }));
    expect.assert(result.hasValue());
    expect(result.value()).toEqual({ offset: 2 });
  });

  it('jumps to the start for home', () => {
    const result = handleTextInputKey('ab', 1, '', key({ home: true }));
    expect.assert(result.hasValue());
    expect(result.value()).toEqual({ offset: 0 });
  });

  it('jumps to the end for end', () => {
    const result = handleTextInputKey('ab', 1, '', key({ end: true }));
    expect.assert(result.hasValue());
    expect(result.value()).toEqual({ offset: 2 });
  });

  it('leaves host-owned keys alone', () => {
    const hostOwned: Partial<Key>[] = [
      { return: true },
      { tab: true },
      { escape: true },
      { upArrow: true },
      { downArrow: true },
      { pageUp: true },
    ];

    for (const overrides of hostOwned) {
      expect(handleTextInputKey('ab', 1, '', key(overrides)).hasValue()).toBe(
        false
      );
    }
  });

  it('leaves shortcut combos alone without editing', () => {
    expect(
      handleTextInputKey('ab', 1, 'c', key({ ctrl: true })).hasValue()
    ).toBe(false);
    expect(
      handleTextInputKey('ab', 1, 'x', key({ meta: true })).hasValue()
    ).toBe(false);
    expect(
      handleTextInputKey('ab', 1, 'w', key({ super: true })).hasValue()
    ).toBe(false);
  });

  it('deletes the word before the cursor for meta+backspace', () => {
    const result = handleTextInputKey(
      'foo bar',
      7,
      '',
      key({ meta: true, backspace: true })
    );
    expect.assert(result.hasValue());
    expect(result.value()).toEqual({ value: 'foo ', offset: 4 });
  });

  it('moves to the word start for ctrl+leftArrow', () => {
    const result = handleTextInputKey(
      'foo bar',
      7,
      '',
      key({ ctrl: true, leftArrow: true })
    );
    expect.assert(result.hasValue());
    expect(result.value()).toEqual({ offset: 4 });
  });

  it('removes the character before the cursor for backspace', () => {
    const result = handleTextInputKey('ab', 1, '', key({ backspace: true }));
    expect.assert(result.hasValue());
    expect(result.value()).toEqual({ value: 'b', offset: 0 });
  });

  it('leaves backspace at the start of the line alone', () => {
    const result = handleTextInputKey('ab', 0, '', key({ backspace: true }));
    expect(result.hasValue()).toBe(false);
  });

  it('removes the character at the cursor for forward delete', () => {
    const result = handleTextInputKey('ab', 1, '', key({ delete: true }));
    expect.assert(result.hasValue());
    expect(result.value()).toEqual({ value: 'a', offset: 1 });
  });

  it('leaves forward delete at the end of the line alone', () => {
    const result = handleTextInputKey('ab', 2, '', key({ delete: true }));
    expect(result.hasValue()).toBe(false);
  });

  it('deletes the word after the cursor for meta+delete', () => {
    const result = handleTextInputKey(
      'foo bar',
      0,
      '',
      key({ meta: true, delete: true })
    );
    expect.assert(result.hasValue());
    expect(result.value()).toEqual({ value: ' bar', offset: 0 });
  });
});

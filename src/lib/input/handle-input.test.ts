import type { Key } from 'ink';
import { describe, expect, it } from 'vitest';
import { applyChunk, handleInput, isChunkEvent } from './handle-input';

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
    ...overrides,
  }) as Key;

const type = (
  char: string,
  input: string,
  offset: number,
  keyOverrides: Partial<Key> = {}
) => handleInput(char, input, offset, key(keyOverrides)).value?.();

describe('handleInput', () => {
  it('inserts a single character after the cursor', () => {
    expect(type('a', 'he', 2)).toEqual({
      value: 'hea',
      offset: 3,
    });
  });

  it('inserts a coalesced keystroke chunk and advances the cursor past all of it', () => {
    // Ink delivers a burst of keystrokes that arrived in one stdin chunk as a
    // single event carrying the whole text, e.g. "hello".
    expect(type('hello', '', 0)).toEqual({
      value: 'hello',
      offset: 5,
    });
  });

  it('inserts a chunk mid-text without disturbing the surrounding text', () => {
    expect(type('cd', 'abef', 2)).toEqual({
      value: 'abcdef',
      offset: 4,
    });
  });

  it('inserts a newline for shift+return', () => {
    expect(type('', 'ab', 2, { return: true, shift: true })).toEqual({
      value: 'ab\n',
      offset: 3,
    });
  });

  it('does not edit for an unhandled ctrl combo', () => {
    expect(handleInput('c', 'ab', 1, key({ ctrl: true })).hasValue()).toBe(
      false
    );
  });

  it('does not edit for an unhandled meta combo', () => {
    expect(handleInput('x', 'ab', 1, key({ meta: true })).hasValue()).toBe(
      false
    );
  });

  it('does not edit for an unhandled super combo', () => {
    expect(handleInput('w', 'ab', 1, key({ super: true })).hasValue()).toBe(
      false
    );
  });

  it('moves to the word start for ctrl+b', () => {
    expect(type('b', 'foo bar', 7, { ctrl: true })).toEqual({ offset: 4 });
  });

  it('moves to the word end for ctrl+f', () => {
    expect(type('f', 'foo bar', 0, { ctrl: true })).toEqual({ offset: 3 });
  });
});

describe('isChunkEvent', () => {
  it('recognises a coalesced multi-character text chunk', () => {
    expect(isChunkEvent('hello', key())).toBe(true);
  });

  it('recognises a chunk containing a line feed', () => {
    expect(isChunkEvent('ab\ncd', key())).toBe(true);
  });

  it('recognises a coalesced chunk with an embedded return', () => {
    expect(isChunkEvent('abc\r', key())).toBe(true);
  });

  it('leaves shift+Enter alone so it inserts a newline', () => {
    // Kitty-protocol terminals report shift+Enter as name 'return' with the
    // shift modifier and '\r' as the text.
    expect(isChunkEvent('\r', key({ return: true, shift: true }))).toBe(false);
  });

  it('leaves plain Enter alone so the submit guard handles it', () => {
    expect(isChunkEvent('\r', key({ return: true }))).toBe(false);
  });

  it('leaves single printable characters alone', () => {
    expect(isChunkEvent('a', key())).toBe(false);
  });

  it('leaves key events without text alone', () => {
    expect(isChunkEvent('', key({ upArrow: true }))).toBe(false);
  });
});

describe('applyChunk', () => {
  it('returns a single insert for a chunk without a line break', () => {
    expect(applyChunk('abc', '', 0)).toEqual([
      { type: 'insert', value: 'abc', offset: 3 },
    ]);
  });

  it('submits the typed text when the chunk ends with a return', () => {
    expect(applyChunk('abc\r', '', 0)).toEqual([
      { type: 'insert', value: 'abc', offset: 3 },
      { type: 'submit', text: 'abc' },
    ]);
  });

  it('submits the current input for a lone return chunk', () => {
    expect(applyChunk('\r', 'hi', 2)).toEqual([{ type: 'submit', text: 'hi' }]);
  });

  it('submits the current input for a lone CRLF chunk', () => {
    expect(applyChunk('\r\n', 'hi', 2)).toEqual([
      { type: 'submit', text: 'hi' },
    ]);
  });

  it('submits an empty input and types into the fresh one for a leading return', () => {
    expect(applyChunk('\rabc', '', 0)).toEqual([
      { type: 'submit', text: '' },
      { type: 'insert', value: 'abc', offset: 3 },
    ]);
  });

  it('inserts text typed after a return into the next (empty) input', () => {
    expect(applyChunk('abc\rdef', '', 0)).toEqual([
      { type: 'insert', value: 'abc', offset: 3 },
      { type: 'submit', text: 'abc' },
      { type: 'insert', value: 'def', offset: 3 },
    ]);
  });

  it('inserts mid-text before the cursor and submits the merged input', () => {
    expect(applyChunk('a\rb', 'x', 1)).toEqual([
      { type: 'insert', value: 'xa', offset: 2 },
      { type: 'submit', text: 'xa' },
      { type: 'insert', value: 'b', offset: 1 },
    ]);
  });

  it('submits each line for consecutive returns', () => {
    expect(applyChunk('a\r\rb', '', 0)).toEqual([
      { type: 'insert', value: 'a', offset: 1 },
      { type: 'submit', text: 'a' },
      { type: 'submit', text: '' },
      { type: 'insert', value: 'b', offset: 1 },
    ]);
  });

  it('treats a CRLF pair as a single return', () => {
    expect(applyChunk('abc\r\n', '', 0)).toEqual([
      { type: 'insert', value: 'abc', offset: 3 },
      { type: 'submit', text: 'abc' },
    ]);
  });

  it('inserts a bare line feed as a newline instead of submitting', () => {
    expect(applyChunk('ab\ncd', '', 0)).toEqual([
      { type: 'insert', value: 'ab\ncd', offset: 5 },
    ]);
  });

  it('merges a trailing line feed into the inserted text', () => {
    expect(applyChunk('ab\n', 'x', 1)).toEqual([
      { type: 'insert', value: 'xab\n', offset: 4 },
    ]);
  });
});

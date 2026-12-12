import { isNil } from '@vxti/typed';
import type { Key } from 'ink';
import { moveCursorVertically } from '../utils/cursor-position';
import { type Optional, wrapOptional } from '@eccentric-agent/common';

export type ChunkAction =
  | { type: 'insert'; value: string; offset: number }
  | { type: 'submit'; text: string };

/**
 * Decides whether a keypress event is a coalesced keystroke chunk rather than
 * a discrete key. Ink delivers keystrokes that arrived in one stdin chunk as a
 * single event carrying the whole text; escape sequences and backspace bytes
 * are always split off beforehand, so any multi-char text is such a chunk, and
 * a line break inside it is an embedded Enter press. Discrete events with a
 * `return` flag (plain or shift+Enter) are deliberately excluded: they are
 * owned by the submit guard and the newline insertion in `handleInput`.
 */
export function isChunkEvent(char: string, key: Key): boolean {
  if (key.return) return false;
  return char.length > 1 || /[\r\n]/.test(char);
}

// Ink coalesces keystrokes that arrive in one stdin chunk into a single event
// carrying the whole text, so `text` may be longer than one character; the
// cursor must move past all of it.
export function insertAtCursor(
  value: string,
  offset: number,
  text: string
): { value: string; offset: number } {
  return {
    value: value.slice(0, offset) + text + value.slice(offset),
    offset: offset + text.length,
  };
}

/**
 * Folds a coalesced keystroke chunk into ordered actions. Ink delivers a burst
 * of keystrokes that arrived in one stdin chunk as a single event carrying the
 * whole text; a carriage return inside it is an Enter press (submits), while a
 * bare line feed inserts a newline. Insert actions carry the absolute value
 * and offset to apply; submit actions carry the text to submit, after which
 * the input is empty.
 */
export function applyChunk(
  chunk: string,
  input: string,
  cursorOffset: number
): ChunkAction[] {
  const actions: ChunkAction[] = [];
  let value = input;
  let offset = cursorOffset;

  const insert = (text: string): void => {
    ({ value, offset } = insertAtCursor(value, offset, text));
    const last = actions[actions.length - 1];
    if (last?.type === 'insert') {
      last.value = value;
      last.offset = offset;
      return;
    }
    actions.push({ type: 'insert', value, offset });
  };

  for (const segment of chunk.split(/(\r\n|\r|\n)/)) {
    if (segment === '') continue;

    if (segment === '\n') {
      insert('\n');
      continue;
    }

    if (segment === '\r' || segment === '\r\n') {
      actions.push({ type: 'submit', text: value });
      value = '';
      offset = 0;
      continue;
    }

    insert(segment);
  }

  return actions;
}

export function handleInput(
  inputChar: string,
  input: string,
  cursorOffset: number,
  key: Key
): Optional<{ value?: string; offset: number }> {
  return wrapOptional(() => {
    const skipWord = key.ctrl || key.meta || key.super;

    // Only word-wise motions are editing keys under a modifier; every other
    // ctrl/meta/super combo is a shortcut (copy, search, ...) and must not
    // insert its raw character into the input.
    const isWordOperation =
      key.leftArrow ||
      key.rightArrow ||
      key.backspace ||
      key.delete ||
      inputChar === 'b' ||
      inputChar === 'f';
    if (skipWord && !isWordOperation) return undefined;

    // macOS terminals with "Option as Meta" send Option+Left/Right as
    // Meta+b / Meta+f (ESC b / ESC f) rather than as arrow escape sequences,
    // so the arrow flags are not set. Treat those as word-wise movement too,
    // alongside the conventional ctrl+b / ctrl+f word motions.
    const wordMotion =
      (key.meta || key.ctrl || key.super) && !key.leftArrow && !key.rightArrow
        ? inputChar === 'b'
          ? -1
          : inputChar === 'f'
            ? 1
            : 0
        : 0;

    // Word deletion: Option+Delete (meta+backspace) removes the word before
    // the cursor; Option+fn+Delete (meta+delete) removes the word after it.
    const deleteWord = skipWord ? (key.backspace ? -1 : key.delete ? 1 : 0) : 0;

    if (key.upArrow || key.downArrow) {
      const offset = moveCursorVertically(
        input,
        cursorOffset,
        key.upArrow ? -1 : 1
      );
      return isNil(offset) ? undefined : { offset };
    }

    const direction = key.leftArrow
      ? -1
      : key.rightArrow
        ? 1
        : wordMotion !== 0
          ? wordMotion
          : deleteWord;

    if (direction !== 0 && !skipWord) {
      // If ctrl is not pressed we just move the cursor by one
      return {
        offset: Math.max(0, Math.min(cursorOffset + direction, input.length)),
      };
    }

    // No change if already at the start and going left
    if (direction === -1 && cursorOffset === 0) return undefined;

    if (skipWord && direction !== 0) {
      const isDelete = key.backspace || key.delete;
      const nextIndex = findWordBoundary(input, cursorOffset, direction);

      if (direction === -1) {
        return {
          offset: nextIndex,
          ...(isDelete
            ? { value: input.slice(0, nextIndex) + input.slice(cursorOffset) }
            : {}),
        };
      }

      return {
        offset: isDelete ? cursorOffset : nextIndex,
        ...(isDelete
          ? { value: input.slice(0, cursorOffset) + input.slice(nextIndex) }
          : {}),
      };
    }

    // Deleting characters
    if (key.backspace) {
      if (cursorOffset === 0) return;

      return {
        offset: cursorOffset - 1,
        value: input.slice(0, cursorOffset - 1) + input.slice(cursorOffset),
      };
    }

    const insert = key.return && key.shift ? '\n' : inputChar;

    // Handle regular input
    return insertAtCursor(input, cursorOffset, insert);
  });
}

/**
 * Finds the cursor position one word away from `cursorOffset`. Going left skips
 * any spaces immediately before the cursor, then the word before those; going
 * right skips any spaces at the cursor, then the word after them.
 */
function findWordBoundary(
  input: string,
  cursorOffset: number,
  direction: number
): number {
  let index = cursorOffset;

  if (direction < 0) {
    while (index > 0 && input[index - 1] === ' ') index--;
    while (index > 0 && input[index - 1] !== ' ') index--;
  } else {
    while (index < input.length && input[index] === ' ') index++;
    while (index < input.length && input[index] !== ' ') index++;
  }

  return index;
}

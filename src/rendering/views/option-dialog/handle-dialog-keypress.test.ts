import type { Key } from 'ink';
import { describe, expect, it } from 'vitest';
import type { InputOption } from '../../../lib/events/events';
import type { KeyPressEvent } from '../../../lib/events/types';
import { isKeyCombinationPressed } from '../../../lib/events/key-combination';
import {
  handleDialogKeyPress,
  nextSelectableRowIndex,
  type DialogKeyState,
} from './handle-dialog-keypress';

const options: InputOption[] = [
  { label: 'One', value: 'one' },
  { label: 'Two', value: 'two' },
];

const baseState: DialogKeyState = {
  options,
  cancellable: true,
  allowTextInput: true,
  search: false,
  highlightedIndex: 0,
  textAreaSelected: false,
  textInput: '',
};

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
    ...overrides,
  }) as Key;

const press = (
  char: string,
  keyOverrides: Partial<Key> = {}
): KeyPressEvent => {
  const event: Pick<KeyPressEvent, 'type' | 'char' | 'key'> = {
    type: 'keypress',
    char,
    key: key(keyOverrides),
  };

  return {
    ...event,
    stopPropagating: () => {},
    isKeyCombinationPressed: combinations =>
      [combinations]
        .flat()
        .some(combination => isKeyCombinationPressed(combination, event)),
  };
};

const TEXT_ROW = baseState.options.length;

describe('handleDialogKeyPress', () => {
  it('exits on ctrl+c', () => {
    expect(handleDialogKeyPress(press('c', { ctrl: true }), baseState)).toEqual(
      {
        type: 'exit',
      }
    );
  });

  it('does not exit on c without ctrl', () => {
    expect(handleDialogKeyPress(press('c'), baseState)).toEqual({
      type: 'ignore',
    });
  });

  it('cancels on escape when cancellable', () => {
    expect(
      handleDialogKeyPress(press('', { escape: true }), baseState)
    ).toEqual({ type: 'cancel' });
  });

  it('ignores escape when not cancellable', () => {
    expect(
      handleDialogKeyPress(press('', { escape: true }), {
        ...baseState,
        cancellable: false,
      })
    ).toEqual({ type: 'ignore' });
  });

  it('toggles the highlighted row on space', () => {
    expect(handleDialogKeyPress(press(' '), baseState)).toEqual({
      type: 'toggle-row',
      index: 0,
    });
  });

  it('moves the highlight with arrow keys', () => {
    expect(
      handleDialogKeyPress(press('', { downArrow: true }), baseState)
    ).toEqual({ type: 'move-highlight', to: 1 });
    expect(
      handleDialogKeyPress(press('', { upArrow: true }), baseState)
    ).toEqual({ type: 'move-highlight', to: 2 });
  });

  it('skips disabled rows when moving', () => {
    const state: DialogKeyState = {
      ...baseState,
      options: [
        { label: 'A', value: 'a' },
        { label: 'B', value: 'b', disabled: true },
        { label: 'C', value: 'c' },
      ],
    };

    expect(handleDialogKeyPress(press('', { downArrow: true }), state)).toEqual(
      { type: 'move-highlight', to: 2 }
    );
  });

  it('submits on return and tab', () => {
    expect(
      handleDialogKeyPress(press('', { return: true }), baseState)
    ).toEqual({ type: 'submit' });
    expect(handleDialogKeyPress(press('', { tab: true }), baseState)).toEqual({
      type: 'submit',
    });
  });

  it('ignores characters on option rows', () => {
    expect(handleDialogKeyPress(press('x'), baseState)).toEqual({
      type: 'ignore',
    });
  });

  describe('with the text area selected', () => {
    const selected: DialogKeyState = {
      ...baseState,
      textAreaSelected: true,
      highlightedIndex: TEXT_ROW,
    };

    it('appends printable characters', () => {
      expect(handleDialogKeyPress(press('a'), selected)).toEqual({
        type: 'append-text',
        char: 'a',
      });
    });

    it('appends spaces', () => {
      expect(handleDialogKeyPress(press(' '), selected)).toEqual({
        type: 'append-text',
        char: ' ',
      });
    });

    it('deletes on backspace and delete', () => {
      expect(
        handleDialogKeyPress(press('', { backspace: true }), selected)
      ).toEqual({ type: 'delete-last-char' });
      expect(
        handleDialogKeyPress(press('', { delete: true }), selected)
      ).toEqual({ type: 'delete-last-char' });
    });

    it('ignores modified characters', () => {
      expect(
        handleDialogKeyPress(press('a', { ctrl: true }), selected)
      ).toEqual({ type: 'ignore' });
    });
  });

  describe('nextSelectableRowIndex', () => {
    const rowCount = 3;
    const allSelectable = () => true;

    it('steps and wraps around the row count', () => {
      expect(nextSelectableRowIndex(2, 1, rowCount, allSelectable)).toBe(0);
      expect(nextSelectableRowIndex(0, -1, rowCount, allSelectable)).toBe(2);
    });

    it('skips unselectable rows while wrapping', () => {
      const selectable = (index: number) => index !== 1;

      expect(nextSelectableRowIndex(0, 1, rowCount, selectable)).toBe(2);
      expect(nextSelectableRowIndex(2, -1, rowCount, selectable)).toBe(0);
    });

    it('keeps the highlighted row when nothing else is selectable', () => {
      expect(nextSelectableRowIndex(1, 1, rowCount, () => false)).toBe(1);
    });

    it('keeps the highlighted row when the list is empty', () => {
      expect(nextSelectableRowIndex(0, 1, 0, () => true)).toBe(0);
    });
  });

  describe('in search mode', () => {
    const searchState: DialogKeyState = { ...baseState, search: true };

    it('cancels on escape even though q is typable', () => {
      expect(
        handleDialogKeyPress(press('', { escape: true }), searchState)
      ).toEqual({ type: 'cancel' });
    });

    it('ignores plain q so it can be typed into the search field', () => {
      expect(handleDialogKeyPress(press('q'), searchState)).toEqual({
        type: 'ignore',
      });
    });

    it('ignores space so it does not toggle the highlighted row', () => {
      expect(handleDialogKeyPress(press(' '), searchState)).toEqual({
        type: 'ignore',
      });
    });

    it('ignores printable characters', () => {
      expect(handleDialogKeyPress(press('x'), searchState)).toEqual({
        type: 'ignore',
      });
    });

    it('ignores modified characters', () => {
      expect(
        handleDialogKeyPress(press('a', { ctrl: true }), searchState)
      ).toEqual({ type: 'ignore' });
    });

    it('moves the highlight with the arrow keys', () => {
      expect(
        handleDialogKeyPress(press('', { downArrow: true }), searchState)
      ).toEqual({ type: 'move-highlight', to: 1 });
      expect(
        handleDialogKeyPress(press('', { upArrow: true }), searchState)
      ).toEqual({ type: 'move-highlight', to: 2 });
    });

    it('submits on return and tab', () => {
      expect(
        handleDialogKeyPress(press('', { return: true }), searchState)
      ).toEqual({ type: 'submit' });
      expect(
        handleDialogKeyPress(press('', { tab: true }), searchState)
      ).toEqual({ type: 'submit' });
    });

    it('still exits on ctrl+c', () => {
      expect(
        handleDialogKeyPress(press('c', { ctrl: true }), searchState)
      ).toEqual({ type: 'exit' });
    });
  });

  describe('with the text row merely highlighted', () => {
    const highlighted: DialogKeyState = {
      ...baseState,
      highlightedIndex: TEXT_ROW,
    };

    it('starts text entry on a printable character', () => {
      expect(handleDialogKeyPress(press('x'), highlighted)).toEqual({
        type: 'append-text',
        char: 'x',
      });
    });

    it('still toggles on space to keep the explicit activation', () => {
      expect(handleDialogKeyPress(press(' '), highlighted)).toEqual({
        type: 'toggle-row',
        index: TEXT_ROW,
      });
    });

    it('deletes on backspace when text was typed', () => {
      expect(
        handleDialogKeyPress(press('', { backspace: true }), {
          ...highlighted,
          textInput: 'hi',
        })
      ).toEqual({ type: 'delete-last-char' });
    });

    it('ignores backspace when no text was typed', () => {
      expect(
        handleDialogKeyPress(press('', { backspace: true }), highlighted)
      ).toEqual({ type: 'ignore' });
    });
  });
});

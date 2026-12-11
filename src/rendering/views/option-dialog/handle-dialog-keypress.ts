import { isNonEmptyString } from '@vxti/typed';
import { KeyCombination } from '../../../lib/constants';
import type { InputOption } from '../../../lib/events/events';
import type { KeyPressEvent } from '../../../lib/events/types';
import { isDisabledRow } from './common';

export interface DialogKeyState {
  options: InputOption[];
  cancellable: boolean | undefined;
  allowTextInput: boolean | undefined;
  search?: boolean;
  highlightedIndex: number;
  textAreaSelected: boolean;
  textInput: string;
}

export type DialogKeyAction =
  | { type: 'exit' }
  | { type: 'cancel' }
  | { type: 'submit' }
  | { type: 'move-highlight'; to: number }
  | { type: 'toggle-row'; index: number }
  | { type: 'append-text'; char: string }
  | { type: 'delete-last-char' }
  | { type: 'ignore' };

/**
 * Turns a key press into the dialog state transition to perform. The free-text
 * row is entered implicitly: typing while it is merely highlighted starts text
 * entry — no explicit activation with space is needed. Space still toggles so
 * multi-select users can add the text row to their selection without typing.
 */
export function handleDialogKeyPress(
  event: KeyPressEvent,
  state: DialogKeyState
): DialogKeyAction {
  if (event.isKeyCombinationPressed(KeyCombination.EXIT))
    return { type: 'exit' };

  const { key, char } = event;

  if (
    event.isKeyCombinationPressed(
      // In search mode plain 'q' must be typable into the search field, so
      // only Escape cancels.
      state.search ? KeyCombination.CLOSE_DIALOG : KeyCombination.CLOSE_SCREEN
    ) &&
    state.cancellable
  ) {
    return { type: 'cancel' };
  }

  // In search mode every editing key (characters, space, backspace, arrows
  // left/right, paste) is consumed and claimed by the search `TextInput`
  // component itself; the dialog must not act on them — space must not toggle
  // rows and characters must not enter the free-text row. 'ignore' means 'not
  // ours', which lets the already-claimed key fall through to nothing.
  if (state.search) {
    if (key.upArrow) return moveHighlight(state, -1);
    if (key.downArrow) return moveHighlight(state, 1);
    if (key.return || key.tab) return { type: 'submit' };
    return { type: 'ignore' };
  }

  if (state.textAreaSelected) return handleTextAreaKeyPress(char, key, state);

  const isTextRowHighlighted =
    state.allowTextInput && state.highlightedIndex === state.options.length;

  if (char === ' ') {
    return { type: 'toggle-row', index: state.highlightedIndex };
  }
  if (
    isTextRowHighlighted &&
    isDeletion(key) &&
    isNonEmptyString(state.textInput)
  ) {
    return { type: 'delete-last-char' };
  }
  if (isTextRowHighlighted && isPrintable(char, key)) {
    return { type: 'append-text', char };
  }

  if (key.upArrow) return moveHighlight(state, -1);
  if (key.downArrow) return moveHighlight(state, 1);
  if (key.return || key.tab) return { type: 'submit' };
  return { type: 'ignore' };
}

function handleTextAreaKeyPress(
  char: string,
  key: KeyPressEvent['key'],
  state: DialogKeyState
): DialogKeyAction {
  if (key.upArrow) return moveHighlight(state, -1);
  if (key.downArrow) return moveHighlight(state, 1);
  if (key.return || key.tab) return { type: 'submit' };
  if (isDeletion(key)) return { type: 'delete-last-char' };
  if (isPrintable(char, key)) return { type: 'append-text', char };
  return { type: 'ignore' };
}

export function getDialogRowCount(
  optionCount: number,
  withTextInputRow: boolean
): number {
  return optionCount + (withTextInputRow ? 1 : 0);
}

/**
 * Wrapping step across the dialog rows that never rests on an unselectable
 * row; a list with no selectable row other than the highlighted one keeps it.
 */
export function nextSelectableRowIndex(
  highlightedIndex: number,
  step: 1 | -1,
  rowCount: number,
  isSelectable: (index: number) => boolean
): number {
  let next = highlightedIndex;
  // A filtered list can become empty; the modulo would produce NaN otherwise.
  if (rowCount === 0) return next;
  do {
    next = (next + step + rowCount) % rowCount;
  } while (!isSelectable(next) && next !== highlightedIndex);
  return next;
}

function moveHighlight(
  { options, allowTextInput, highlightedIndex }: DialogKeyState,
  step: 1 | -1
): DialogKeyAction {
  const rowCount = getDialogRowCount(options.length, Boolean(allowTextInput));
  return {
    type: 'move-highlight',
    to: nextSelectableRowIndex(
      highlightedIndex,
      step,
      rowCount,
      index => !isDisabledRow(index, options)
    ),
  };
}

function isDeletion(key: KeyPressEvent['key']): boolean {
  return key.backspace || key.delete;
}

function isPrintable(char: string, key: KeyPressEvent['key']): boolean {
  return !key.ctrl && !key.meta && !key.escape && char.length === 1;
}

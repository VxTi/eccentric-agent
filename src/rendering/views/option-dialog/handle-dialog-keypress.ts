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
}

export type DialogKeyAction =
  | { type: 'exit' }
  | { type: 'cancel' }
  | { type: 'submit' }
  | { type: 'move-highlight'; to: number }
  | { type: 'toggle-row'; index: number }
  | { type: 'ignore' };

/**
 * Turns a key press into the dialog state transition to perform. The free-text
 * row is focused implicitly: highlighting it mounts its `TextInput`, which
 * owns every editing key (characters, space, deletions, paste). The dialog
 * yields those keys and keeps only navigation and submission — enter submits
 * the typed text, so space never selects the text row.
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

  const isTextRowHighlighted =
    state.allowTextInput && state.highlightedIndex === state.options.length;

  // While the text row is focused its `TextInput` claims the editing keys;
  // yielding them here keeps the dialog from toggling or navigating on them.
  if (isTextRowHighlighted && (isPrintable(char, key) || isDeletion(key))) {
    return { type: 'ignore' };
  }

  if (char === ' ') {
    return { type: 'toggle-row', index: state.highlightedIndex };
  }
  if (key.upArrow) return moveHighlight(state, -1);
  if (key.downArrow) return moveHighlight(state, 1);
  if (key.return || key.tab) return { type: 'submit' };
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

// Return and tab arrive as single-character control chars but stay
// host-owned: they submit, they never type into the text row.
function isPrintable(char: string, key: KeyPressEvent['key']): boolean {
  return (
    !key.ctrl &&
    !key.meta &&
    !key.escape &&
    !key.return &&
    !key.tab &&
    char.length === 1
  );
}

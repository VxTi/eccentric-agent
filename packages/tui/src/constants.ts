import { type NonEmptyArray } from '@vxti/typed';
import type { KeyCombination as KeyCombinationType } from './utils/key-combination';

export const CURSOR_BLINK_INTERVAL_MS = 500;

export const LIST_ITEM_SELECTED_SYMBOL = '❯';
export const LIST_ITEM_CHECKED_SYMBOL = '◉';
export const LIST_ITEM_UNCHECKED_SYMBOL = '◯';

export const KeyCombination = {
  EXIT: 'ctrl+c',
  CLOSE_SCREEN: ['esc', 'q'],
  CLOSE_DIALOG: 'esc',

  AUTO_MODE: 'ctrl+a',
  INTERRUPT_TURN: 'ctrl+c',
  PICK_SELECTION: ['return', 'tab'],
  TOGGLE_ERRORS: 'ctrl+e',
} as const satisfies Record<
  string,
  KeyCombinationType | NonEmptyArray<KeyCombinationType>
>;

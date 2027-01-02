import { type NonEmptyArray } from '@vxti/typed';
import type { KeyCombination as KeyCombinationType } from './utils/key-combination';

export const CURSOR_BLINK_INTERVAL_MS = 500;

export const DEFAULT_SESSION_TITLE = 'New session';
export const PROCESS_TITLE_PREFIX = 'Eca - ';
export const TERMINAL_TITLE_OSC_PREFIX = '\x1b]0;';
export const TERMINAL_TITLE_OSC_SUFFIX = '\x07';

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

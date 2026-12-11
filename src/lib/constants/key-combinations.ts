import { type NonEmptyArray } from '@vxti/typed';
import type { KeyCombination as KeyCombinationType } from '../events/key-combination';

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

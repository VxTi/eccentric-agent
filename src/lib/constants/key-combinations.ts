import { type NonEmptyArray } from '@vxti/typed';
import type { KeyCombination as KeyCombinationType } from '../events/key-combination';

export const KeyCombination = {
  AUTO_MODE: 'ctrl+a',
  INTERRUPT_TURN: 'ctrl+c',
  PICK_SELECTION: ['return', 'tab'],
} as const satisfies Record<
  string,
  KeyCombinationType | NonEmptyArray<KeyCombinationType>
>;

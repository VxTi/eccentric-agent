import { split } from '@vxti/typed';
import type { Key } from 'ink';

const functionKeys = [
  'ctrl',
  'shift',
  'meta',
  'up-arrow',
  'down-arrow',
  'left-arrow',
  'right-arrow',
  'end',
  'return',
  'esc',
  'tab',
  'super',
  'hyper',
  'delete',
] as const;

export type FunctionKey = (typeof functionKeys)[number];

export type CharacterKey =
  | 'a'
  | 'b'
  | 'c'
  | 'd'
  | 'e'
  | 'f'
  | 'g'
  | 'h'
  | 'i'
  | 'j'
  | 'k'
  | 'l'
  | 'm'
  | 'n'
  | 'o'
  | 'p'
  | 'q'
  | 'r'
  | 's'
  | 't'
  | 'u'
  | 'v'
  | 'w'
  | 'x'
  | 'y'
  | 'z';

export type InputKey = FunctionKey | CharacterKey;

export type KeyCombination =
  | CharacterKey
  | FunctionKey
  | `${FunctionKey}+${CharacterKey}`
  | `${FunctionKey}+${FunctionKey}+${CharacterKey}`;

interface KeyEvent {
  char: string;
  key: Key;
}

function isFunctionKey(input: InputKey): input is FunctionKey {
  return functionKeys.some(key => key === input);
}

function isFunctionKeyPressed(event: KeyEvent, key: FunctionKey): boolean {
  switch (key) {
    case 'left-arrow':
      return event.key.leftArrow;
    case 'right-arrow':
      return event.key.rightArrow;
    case 'end':
      return event.key.end;
    case 'return':
      return event.key.return;
    case 'esc':
      return event.key.escape;
    case 'tab':
      return event.key.tab;
    case 'super':
      return event.key.super;
    case 'hyper':
      return event.key.hyper;
    case 'delete':
      return event.key.delete;
    case 'ctrl':
      return event.key.ctrl;
    case 'shift':
      return event.key.shift;
    case 'meta':
      return event.key.meta;
    case 'up-arrow':
      return event.key.upArrow;
    case 'down-arrow':
      return event.key.downArrow;
    default:
      return false;
  }
}

function isKeyDown(event: KeyEvent, key: InputKey): boolean {
  if (isFunctionKey(key)) return isFunctionKeyPressed(event, key);

  return event.char === key;
}

export function isKeyCombinationPressed(
  combination: KeyCombination,
  event: KeyEvent
): boolean {
  const keys = split(combination, '+');

  return keys.every(key => isKeyDown(event, key));
}

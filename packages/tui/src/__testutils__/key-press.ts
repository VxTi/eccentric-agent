import type { Key } from 'ink';
import type { EventPayload, KeyPressEvent } from '../events/types';
import { isKeyCombinationPressed } from '../utils/key-combination';

export function buildKey(updates: Partial<Key> = {}): Key {
  return {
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
    ...updates,
  } as Key;
}

// Mirrors the real dispatcher: `useInput` builds the key-press event with an
// `isKeyCombinationPressed` bound to the char/key pair (see
// `EventWrapperProvider`), so synthetic presses carry the same closure.
export function buildKeyPress(
  char: string,
  keyUpdates: Partial<Key> = {}
): EventPayload<KeyPressEvent> {
  const event: Pick<KeyPressEvent, 'type' | 'char' | 'key'> = {
    type: 'keypress',
    char,
    key: buildKey(keyUpdates),
  };

  return {
    ...event,
    isKeyCombinationPressed: combinations =>
      [combinations]
        .flat()
        .some(combination => isKeyCombinationPressed(combination, event)),
  };
}

export interface KeyPressDispatcher {
  dispatch: (event: EventPayload<KeyPressEvent>) => void;
}

export async function dispatchKeyPresses(
  dispatcher: KeyPressDispatcher,
  presses: EventPayload<KeyPressEvent>[],
  delayMs = 10
): Promise<void> {
  for (const event of presses) {
    dispatcher.dispatch(event);
    await new Promise(resolve => setTimeout(resolve, delayMs));
  }
}

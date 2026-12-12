import type { NonEmptyArray } from '@vxti/typed';
import type { Key } from 'ink';
import type { KeyCombination } from '../utils/key-combination';

interface IEvent<T extends string> {
  type: T;
  /**
   * Claims the key press: later handlers and the input field's own handling
   * will not see it.
   */
  stopPropagating: () => void;
}

export type MouseButton = 0 | 1 | 2;
export type MouseEventKind = 'move' | 'down' | 'up';

export interface MouseEvent extends IEvent<'mouse'> {
  kind: MouseEventKind;
  button: MouseButton;
  // 0-based column/row within the terminal viewport.
  x: number;
  y: number;
}

export type WheelDirection = 1 | -1;
export interface WheelEvent extends IEvent<'wheel'> {
  direction: WheelDirection;
  x: number;
  y: number;
}

export interface KeyPressEvent extends IEvent<'keypress'> {
  char: string;
  key: Key;
  isKeyCombinationPressed: (
    combinations: KeyCombination | NonEmptyArray<KeyCombination>
  ) => boolean;
}

export type Event = MouseEvent | WheelEvent | KeyPressEvent;
export type EventType = Event['type'];
export type EventPayload<M extends Event = Event> = M extends unknown
  ? Omit<M, 'stopPropagating'>
  : never;

export type EventHandler<T extends Event = Event> = (event: T) => void;

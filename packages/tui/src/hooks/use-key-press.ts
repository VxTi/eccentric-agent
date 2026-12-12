import type { EventHandler, KeyPressEvent } from '../../lib/events/types';
import { type DependencyList, useEffect } from 'react';
import { useEventWrapper } from '../context/input-event-context';

/**
 * Subscribes to key presses dispatched. Call
 * `event.stopPropagation()` to claim the key press, keeping it away from
 * later handlers.
 */
export function useKeyPress(
  handler: EventHandler<KeyPressEvent>,
  deps?: DependencyList
): void {
  const { subscribe } = useEventWrapper();

  useEffect(() => subscribe('keypress', handler), [handler, subscribe, deps]);
}

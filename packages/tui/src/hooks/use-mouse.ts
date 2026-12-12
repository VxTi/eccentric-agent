import type { EventHandler, MouseEvent } from '../../lib/events/types';
import { type DependencyList, useEffect } from 'react';
import { useEventWrapper } from '../context/input-event-context';

/**
 * Subscribes the given listener to global mouse events for the lifetime of the component.
 *
 * @param listener - Invoked with each {@link MouseEvent} emitted by the mouse input source.
 * @param deps - Extra dependencies; when they change, the listener is resubscribed.
 */
export function useMouse(
  listener: EventHandler<MouseEvent>,
  deps?: DependencyList
) {
  const { subscribe } = useEventWrapper();

  useEffect(() => subscribe('mouse', listener), [listener, deps, subscribe]);
}

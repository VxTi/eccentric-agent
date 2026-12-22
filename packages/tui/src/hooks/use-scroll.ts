import type { EventHandler, WheelEvent } from '../events/types';
import { useEffect, useRef } from 'react';
import { useEventWrapper } from '../context/input-event-context';

export interface ScrollEvent extends Pick<
  WheelEvent,
  'stopPropagating' | 'direction'
> {
  mouseX: number;
  mouseY: number;
  scrollDy: number;
}

export type ScrollCallback = (params: ScrollEvent) => void;

interface ScrollHookConfig {
  linesPerEvent?: number;
}

/**
 * Subscribes to wheel events and reports a constant scroll step per event.
 *
 * Each wheel event produces `scrollDy = -direction * linesPerEvent`, fully
 * independent of wall-clock time — there is no velocity smoothing.
 *
 * The subscription is established once per wheel source; the latest `callback`
 * is read at event time, so callers may pass fresh closures every render.
 *
 * @param callback - Invoked for each wheel event with the computed {@link ScrollEvent}.
 * @param config - Optional configuration
 */
export function useScroll(callback: ScrollCallback, config?: ScrollHookConfig) {
  const { subscribe } = useEventWrapper();
  const callbackRef = useRef(callback);
  const linesPerEvent = config?.linesPerEvent ?? 1;

  useEffect(() => {
    callbackRef.current = callback;
  });

  useEffect(() => {
    const listener: EventHandler<WheelEvent> = ({
      direction,
      x,
      y,
      stopPropagating,
    }) => {
      const scrollDy = -direction * linesPerEvent;

      callbackRef.current({
        direction,
        mouseX: x,
        mouseY: y,
        scrollDy,
        stopPropagating,
      });
    };

    return subscribe('wheel', listener);
  }, [subscribe, linesPerEvent]);
}

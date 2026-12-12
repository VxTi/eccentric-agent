import type { EventHandler, WheelEvent } from '../../lib/events/types';
import { useEffect, useRef } from 'react';
import { useEventWrapper } from '../context/input-event-context';

const SCROLL_STEP = 1;

export interface ScrollEvent extends Pick<
  WheelEvent,
  'stopPropagating' | 'direction'
> {
  mouseX: number;
  mouseY: number;
  scrollDy: number;
}

export type ScrollCallback = (params: ScrollEvent) => void;

type ScrollAccelerationFn = (dt: number) => number;

interface ScrollHookConfig {
  scrollAccelerator?: ScrollAccelerationFn;
}

export const ScrollAcceleration = {
  accelerated: (dt: number) => 70 / Math.max(40, dt),
  noAcceleration: (dt: number) => dt,
} as const satisfies Record<string, ScrollAccelerationFn>;

/**
 * Subscribes to wheel events and reports velocity-smoothed scroll deltas.
 *
 * Each wheel event produces a `scrollDy` whose magnitude scales with the time since the
 * previous event (fast scrolling yields larger deltas), normalized against a 70 ms interval
 * and capped so that pauses longer than 70 ms still count as a single step.
 *
 * The subscription is established once per wheel source; the latest `callback` and
 * `config` are read at event time, so callers may pass fresh closures every render.
 *
 * @param callback - Invoked for each wheel event with the computed {@link ScrollEvent}.
 * @param config - Optional configuration
 */
export function useScroll(callback: ScrollCallback, config?: ScrollHookConfig) {
  const { subscribe } = useEventWrapper();
  const callbackRef = useRef(callback);
  const acceleratorFn =
    config?.scrollAccelerator ?? ScrollAcceleration.noAcceleration;

  useEffect(() => {
    callbackRef.current = callback;
  });

  useEffect(() => {
    let lastScrollTimeMs = -1;

    const listener: EventHandler<WheelEvent> = ({
      direction,
      x,
      y,
      stopPropagating,
    }) => {
      const now = Date.now();
      const dt = lastScrollTimeMs === -1 ? 0 : now - lastScrollTimeMs;
      lastScrollTimeMs = now;

      const scrollDy = -direction * SCROLL_STEP * acceleratorFn(dt);

      callbackRef.current({
        direction,
        mouseX: x,
        mouseY: y,
        scrollDy,
        stopPropagating,
      });
    };

    return subscribe('wheel', listener);
  }, [subscribe, acceleratorFn]);
}

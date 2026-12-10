import type { Nullable } from '@vxti/typed';
import type { DOMElement } from 'ink';
import { type RefObject, useEffect, useRef, useState } from 'react';
import { createCoalescer } from '../../lib/utils/frame-coalescer';
import { ScrollAcceleration, useScroll } from './use-scroll';
import { usePointerFocus } from './use-pointer-focus';

// Wheel deltas are applied once per frame; matches the `maxFps: 60` Ink render cap in main.tsx.
const WHEEL_FRAME_INTERVAL_MS = Math.ceil(1000 / 60);

const sumDeltas = (total: number, delta: number): number => total + delta;

/**
 * Turns wheel events over the referenced container into coalesced scroll
 * deltas, invoking `onDelta` at most once per frame while the pointer hovers
 * the container. Wheel events elsewhere are ignored so sibling hit-tested
 * views keep ownership of their own scrolling.
 */
export function useWheelScroll(
  containerRef: RefObject<Nullable<DOMElement>>,
  onDelta: (delta: number) => void
): void {
  const onDeltaRef = useRef(onDelta);

  useEffect(() => {
    onDeltaRef.current = onDelta;
  });

  const [queueWheelDelta] = useState(() =>
    createCoalescer({
      intervalMs: WHEEL_FRAME_INTERVAL_MS,
      empty: 0,
      merge: sumDeltas,
      flush: delta => onDeltaRef.current(delta),
    })
  );

  // Wheel events are only meaningful while the pointer sits inside the scroll
  // area; everywhere else they belong to other hit-tested views.
  const isPointerInScrollArea = usePointerFocus(containerRef);

  useScroll(
    ({ scrollDy }) => {
      if (!isPointerInScrollArea) return;
      queueWheelDelta(scrollDy);
    },
    { scrollAccelerator: ScrollAcceleration.accelerated }
  );
}

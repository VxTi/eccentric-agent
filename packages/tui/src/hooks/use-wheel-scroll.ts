import type { Nullable } from '@vxti/typed';
import type { DOMElement } from 'ink';
import { type RefObject, useEffect, useRef, useState } from 'react';
import { createCoalescer, FRAME_INTERVAL_MS } from '../utils/frame-coalescer';
import { useScroll } from './use-scroll';
import { usePointerFocus } from './use-pointer-focus';

const sumDeltas = (total: number, delta: number): number => total + delta;

// Constant 3 lines per wheel notch, matching vim/less wheel scrolling — deterministic like vi.
const WHEEL_LINES_PER_EVENT = 3;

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
      intervalMs: FRAME_INTERVAL_MS,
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
    { linesPerEvent: WHEEL_LINES_PER_EVENT }
  );
}

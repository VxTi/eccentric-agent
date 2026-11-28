import type { MouseEvent } from '../../lib/mouse-input';
import { isNil, isNotNil } from '@vxti/typed';
import { Box, type DOMElement, measureElement } from 'ink';
import { type ReactNode, useRef } from 'react';
import {
  useScrollOffset,
  useMouse,
  isWithinBounds,
  type Bounds,
} from '../hooks';

interface ButtonProps {
  onPointerEnter?: (event: MouseEvent) => void;
  onPointerLeave?: (event: MouseEvent) => void;
  onMousePress?: (event: MouseEvent) => void;
  children: ReactNode;
}

export function Button({
  onPointerEnter,
  onPointerLeave,
  onMousePress,
  children,
}: ButtonProps) {
  const boundsRef = useRef<DOMElement>(null);
  const scrollOffset = useScrollOffset();
  const hoverStateRef = useRef(false);

  useMouse(
    event => {
      const bounds = boundsRef.current;
      if (
        !isNotNil(bounds) ||
        (isNil(onPointerEnter) && isNil(onPointerLeave) && isNil(onMousePress))
      )
        return;

      const outcome = resolveButtonEvent(
        event,
        measureElement(bounds),
        scrollOffset.current
      );

      if (outcome === 'hover' && !hoverStateRef.current) {
        onPointerEnter?.(event);
      } else if (outcome === 'unhover' && hoverStateRef.current) {
        onPointerLeave?.(event);
      } else if (outcome === 'press') {
        onMousePress?.(event);
      }

      hoverStateRef.current = updateHoverState(hoverStateRef.current, outcome);
    },
    [onPointerLeave, onMousePress, onPointerEnter]
  );

  return (
    <Box ref={boundsRef} flexShrink={1}>
      {children}
    </Box>
  );
}

const LEFT_MOUSE_BUTTON = 0;

export type ButtonEventOutcome = 'hover' | 'unhover' | 'press' | 'ignore';

/**
 * A press happens inside the bounds, so it proves the pointer is over the
 * button; ignored events (other buttons, presses elsewhere) say nothing about
 * the pointer's position and leave the hover state untouched.
 */
export function updateHoverState(
  wasHovered: boolean,
  outcome: ButtonEventOutcome
): boolean {
  if (outcome === 'hover' || outcome === 'press') return true;
  if (outcome === 'unhover') return false;
  return wasHovered;
}

/**
 * Resolves a raw mouse event against the button's layout bounds into a single
 * outcome. Mouse events carry viewport coordinates while `measureElement`
 * reports layout coordinates, so `contentOffsetY` bridges the two.
 */
export function resolveButtonEvent(
  event: MouseEvent,
  bounds: Bounds,
  contentOffsetY: number
): ButtonEventOutcome {
  const over = isWithinBounds(event.x, event.y + contentOffsetY, bounds);

  if (event.kind === 'move') return over ? 'hover' : 'unhover';
  if (event.kind !== 'down' || event.button !== LEFT_MOUSE_BUTTON || !over) {
    return 'ignore';
  }

  return 'press';
}

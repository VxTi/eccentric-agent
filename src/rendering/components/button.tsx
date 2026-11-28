import type { MouseEvent } from '../../lib/mouse-input';
import { isNotNil } from '@vxti/typed';
import { Box, Text, type DOMElement, measureElement } from 'ink';
import { useRef, useState } from 'react';
import { useScrollOffset } from '../context/scroll-offset-context';
import { useMouse } from '../hooks/use-mouse';
import { isWithinBounds, type Bounds } from '../hooks/use-pointer-focus';

const LEFT_MOUSE_BUTTON = 0;

export type ButtonEventOutcome = 'hover' | 'unhover' | 'press' | 'ignore';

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

interface ButtonProps {
  label: string;
  onPress: () => void;
}

export function Button({ label, onPress }: ButtonProps) {
  const boundsRef = useRef<DOMElement>(null);
  const scrollOffset = useScrollOffset();
  const [hovering, setHovering] = useState(false);

  useMouse(
    event => {
      const bounds = boundsRef.current;
      if (!isNotNil(bounds)) return;

      const outcome = resolveButtonEvent(
        event,
        measureElement(bounds),
        scrollOffset.current
      );

      if (outcome === 'hover') setHovering(true);
      else if (outcome === 'unhover') setHovering(false);
      else if (outcome === 'press') onPress();
    },
    [onPress]
  );

  return (
    <Box ref={boundsRef} flexShrink={1}>
      <Text wrap="wrap" dimColor={hovering}>
        {label}
      </Text>
    </Box>
  );
}

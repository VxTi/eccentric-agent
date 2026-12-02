import type { EventHandler, MouseEvent } from '../../../lib/events/types';
import { isNil, isNotNil, type Nullable } from '@vxti/typed';
import { Box, type DOMElement, measureElement } from 'ink';
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useRef,
  useSyncExternalStore,
} from 'react';
import {
  useScrollOffset,
  useMouse,
  isWithinBounds,
  type Bounds,
} from '../../hooks';

type BoxProps = Omit<Parameters<typeof Box>[0], 'ref'>;

interface ButtonProps extends BoxProps {
  onPointerEnter?: Nullable<EventHandler<MouseEvent>>;
  onPointerLeave?: Nullable<EventHandler<MouseEvent>>;
  onMousePress?: Nullable<EventHandler<MouseEvent>>;
  children: ReactNode;
  ref?: RefObject<ButtonState | null>;
}

/**
 * Hover state shared with the outside world through the component's `ref`.
 * `hovering` is owned by the Button — writing it notifies subscribers, so
 * only components that called `useButtonState` re-render.
 */
export interface ButtonState {
  hovering: boolean;
  subscribe(listener: () => void): () => void;
}

export function createButtonState(): ButtonState {
  const listeners = new Set<() => void>();
  let hovering = false;

  return {
    get hovering() {
      return hovering;
    },
    set hovering(next) {
      if (next === hovering) return;
      hovering = next;
      listeners.forEach(notify => notify());
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/**
 * Subscribes to the hover state of the button behind `ref`. The hook — not
 * the Button — creates the state, so it exists before any subscription and
 * the ref is never null once the hook ran. Reading `hovering` here re-renders
 * only the calling component; the Button itself never re-renders from it.
 */
export function useButtonState(): {
  hovering: boolean;
  ref: RefObject<ButtonState | null>;
} {
  const ref = useRef<ButtonState>(createButtonState());
  const state = ref.current;
  const subscribe = useCallback(
    (listener: () => void) => state.subscribe(listener),
    [state]
  );
  const hovering = useSyncExternalStore(subscribe, () => state.hovering);

  return { hovering, ref };
}

export function Button({
  onPointerEnter,
  onPointerLeave,
  onMousePress,
  children,
  ref,
  ...rest
}: ButtonProps) {
  const boundsRef = useRef<DOMElement>(null);
  const scrollOffset = useScrollOffset();
  const hoverStateRef = useRef(false);

  useMouse(
    event => {
      const bounds = boundsRef.current;
      if (!isNotNil(bounds)) return;

      const state = ref?.current;
      if (
        isNil(state) &&
        isNil(onPointerEnter) &&
        isNil(onPointerLeave) &&
        isNil(onMousePress)
      )
        return;

      const outcome = resolveButtonEvent(
        event,
        measureElement(bounds),
        scrollOffset?.current ?? 0
      );

      const wasHovered = hoverStateRef.current;
      hoverStateRef.current = updateHoverState(wasHovered, outcome);

      if (isNotNil(state)) state.hovering = hoverStateRef.current;

      if (outcome === 'hover' && !wasHovered) {
        onPointerEnter?.(event);
      } else if (outcome === 'unhover' && wasHovered) {
        onPointerLeave?.(event);
      } else if (outcome === 'press') {
        onMousePress?.(event);
      }
    },
    [onPointerLeave, onMousePress, onPointerEnter, ref]
  );

  return (
    <Box ref={boundsRef} flexShrink={1} {...rest}>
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
  contentOffsetY: number = 0
): ButtonEventOutcome {
  const over = isWithinBounds(event.x, event.y + contentOffsetY, bounds);

  if (event.kind === 'move') return over ? 'hover' : 'unhover';
  if (event.kind !== 'down' || event.button !== LEFT_MOUSE_BUTTON || !over) {
    return 'ignore';
  }

  return 'press';
}

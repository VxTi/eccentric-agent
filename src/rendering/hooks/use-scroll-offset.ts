import { type RefObject, useContext } from 'react';
import { ScrollOffsetContext } from '../context/scroll-offset-context';

/**
 * The scroll container's current `contentOffsetY`, handed over as a ref so
 * hit-testing consumers can read it at event time without re-rendering on
 * every scroll tick. Layout coordinates from `measureElement` exclude the
 * offset; viewport coordinates from mouse events include it.
 *
 * `undefined` when the component renders outside any scroll view: its
 * viewport coordinates already match its layout coordinates, so no
 * translation is needed.
 */
export function useScrollOffset(): RefObject<number> | undefined {
  return useContext(ScrollOffsetContext);
}

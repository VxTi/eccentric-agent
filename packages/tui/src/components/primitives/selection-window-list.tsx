import { Box, type DOMElement, Text } from 'ink';
import { Fragment, type ReactNode, type RefObject, useRef } from 'react';
import { Color } from '@eccentric-agent/common';
import { usePointerFocus, useScroll } from '../../hooks';

interface SelectionWindowListProps<T> {
  items: readonly T[];
  selectedIndex: number;
  windowSize: number;
  onWheelStep: (step: 1 | -1) => void;
  children: (item: T, index: number) => ReactNode;
  containerRef?: RefObject<DOMElement | null>;
}

/**
 * A selection-driven list window shared by views whose wheel and keyboard
 * navigation move the *selection*: only the rows around the selected one are
 * rendered, the window follows it centred, and wheel events step the selection
 * while the pointer hovers the list.
 */
export function SelectionWindowList<T>({
  items,
  selectedIndex,
  windowSize,
  onWheelStep,
  children,
  containerRef,
}: SelectionWindowListProps<T>): ReactNode {
  const ownRef = useRef<DOMElement>(null);
  const ref = containerRef ?? ownRef;
  const containerFocussed = usePointerFocus(ref);

  useScroll(({ direction }) => {
    if (!containerFocussed) return;
    // The lib reports wheel up as 1, so the step is negated to move the
    // selection with the wheel.
    onWheelStep(direction === 1 ? -1 : 1);
  });

  const { startIndex, itemsAfter } = getSelectionWindow(
    selectedIndex,
    items.length,
    windowSize
  );
  const shownItems = items.slice(
    startIndex,
    startIndex + Math.min(windowSize, items.length - startIndex)
  );

  return (
    <Box flexDirection="column" ref={ref}>
      {shownItems.map((item, i) => (
        <Fragment key={startIndex + i}>
          {children(item, startIndex + i)}
        </Fragment>
      ))}
      {items.length > windowSize && (
        // The footer line stays put at the bottom of a scrollable list
        // (as `...`) so reaching the last row does not shift the layout.
        <Text color={Color.DISABLED_FG}>
          {itemsAfter > 0 ? `  +${itemsAfter} more` : '  ...'}
        </Text>
      )}
    </Box>
  );
}

interface SelectionWindow {
  startIndex: number;
  itemsAfter: number;
}

/**
 * Window of list rows shown around the selected row: centred on it, clamped to
 * the list bounds, with the rows hidden below it counted for the footer. With
 * fewer items than the window the clamp collapses to a full list from the top.
 */
export function getSelectionWindow(
  selectedIndex: number,
  itemCount: number,
  windowSize: number
): SelectionWindow {
  const halfWindow = Math.floor(windowSize / 2);
  const maxStartIndex = Math.max(0, itemCount - windowSize);
  const startIndex = Math.max(
    0,
    Math.min(maxStartIndex, selectedIndex - halfWindow)
  );

  return {
    startIndex,
    itemsAfter: Math.max(0, itemCount - (startIndex + windowSize)),
  };
}

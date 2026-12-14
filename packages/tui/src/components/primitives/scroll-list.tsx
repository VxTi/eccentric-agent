import { isNotNil } from '@vxti/typed';
import { Box, type DOMElement, useBoxMetrics } from 'ink';
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from 'react';
import { useWheelScroll } from '../../hooks';
import { ScrollOffsetProvider } from '../../context/scroll-offset-context';

interface ScrollListProps {
  containerRef: RefObject<DOMElement | null>;
  children: ReactNode;
  followContent?: boolean;
  scrollTop?: number;
  onScrollTopChange?: (scrollTop: number) => void;
}

export function ScrollList({
  containerRef,
  children,
  followContent = false,
  scrollTop: controlledScrollTop,
  onScrollTopChange,
}: ScrollListProps): ReactNode {
  const contentRef = useRef<DOMElement>(null);
  const scrollOffsetRef = useRef(0);
  const [ownScrollTop, setOwnScrollTop] = useState<number>(0);
  const isPinnedToBottom = useRef<boolean>(true);
  const scrollTargetRef = useRef<number>(0);
  const scrollToRef = useRef<(next: number) => void>(() => undefined);

  const isControlled = isNotNil(controlledScrollTop);

  const containerMetrics = useBoxMetrics(containerRef);
  const contentMetrics = useBoxMetrics(contentRef);

  const maxScroll = Math.max(
    0,
    Math.floor(contentMetrics.clientHeight - containerMetrics.clientHeight)
  );

  const followedScrollTop =
    followContent && isPinnedToBottom.current
      ? maxScroll
      : Math.min(ownScrollTop, maxScroll);
  // scrollTop is a row index, so it is always a whole number: the velocity-
  // smoothed wheel deltas stay fractional in the scroll target below and are
  // floored when applied.
  const scrollTop = isControlled
    ? Math.floor(controlledScrollTop)
    : followedScrollTop;

  const scrollTo = (next: number): void => {
    const bounded = Math.min(Math.max(next, 0), maxScroll);

    if (isControlled) {
      onScrollTopChange?.(Math.floor(bounded));
    } else {
      isPinnedToBottom.current = bounded >= maxScroll;
      setOwnScrollTop(Math.floor(bounded));
    }
    scrollTargetRef.current = bounded;
  };

  useWheelScroll(containerRef, delta =>
    scrollToRef.current(scrollTargetRef.current + delta)
  );

  useEffect(() => {
    scrollToRef.current = scrollTo;
  });

  useEffect(() => {
    // `scrollTo` already left an up-to-date target behind; re-syncing from the
    // floored `scrollTop` here would discard its fractional remainder, so the
    // target is only touched for scroll changes made outside `scrollTo`.
    if (scrollTop !== Math.floor(scrollTargetRef.current)) {
      scrollTargetRef.current = scrollTop;
    }
    scrollOffsetRef.current = scrollTop;
  }, [scrollTop]);

  return (
    <ScrollOffsetProvider offset={scrollOffsetRef}>
      <Box
        ref={contentRef}
        contentOffsetY={scrollTop}
        flexDirection="column"
        alignItems="flex-start"
        flexShrink={0}
      >
        {children}
      </Box>
    </ScrollOffsetProvider>
  );
}

import { isNotNil } from '@vxti/typed';
import { Box, type DOMElement, useBoxMetrics } from 'ink';
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from 'react';
import { ScrollAcceleration, usePointerFocus, useScroll } from '../../hooks';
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

  const isControlled = isNotNil(controlledScrollTop);
  const scrollTop = isControlled ? controlledScrollTop : ownScrollTop;

  const containerMetrics = useBoxMetrics(containerRef);
  const contentMetrics = useBoxMetrics(contentRef);

  const maxScroll = Math.max(
    0,
    contentMetrics.clientHeight - containerMetrics.clientHeight
  );

  const scrollTo = (next: number): void => {
    const clamped = Math.min(Math.max(next, 0), maxScroll);

    if (isControlled) {
      onScrollTopChange?.(clamped);
      return;
    }

    isPinnedToBottom.current = clamped >= maxScroll;
    setOwnScrollTop(clamped);
  };

  // Wheel events are only meaningful while the pointer sits inside the scroll
  // area; everywhere else they belong to other hit-tested views.
  const isPointerInScrollArea = usePointerFocus(containerRef);

  useScroll(
    ({ scrollDy }) => {
      if (!isPointerInScrollArea) return;
      scrollTo(scrollTop + scrollDy);
    },
    [isPointerInScrollArea, scrollTop, maxScroll, isControlled],
    { scrollAccelerator: ScrollAcceleration.accelerated }
  );

  // Follow the content while pinned to the bottom (e.g. as the agent streams
  // a response); when unpinned, only clamp against the content shrinking.
  useEffect(() => {
    if (isControlled || !followContent) return;

    setOwnScrollTop(prev =>
      isPinnedToBottom.current ? maxScroll : Math.min(prev, maxScroll)
    );
  }, [maxScroll, isControlled, followContent]);

  useEffect(() => {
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

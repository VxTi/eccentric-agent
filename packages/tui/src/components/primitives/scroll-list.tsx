import { isNil, isNotNil, type Nullable } from '@vxti/typed';
import { Box, type DOMElement, useBoxMetrics } from 'ink';
import {
  createContext,
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import { useWheelScroll } from '../../hooks';
import { ScrollOffsetProvider } from '../../context/scroll-offset-context';
import { FRAME_INTERVAL_MS } from '../../utils/frame-coalescer';
import { createGlider } from '../../utils/scroll-glider';
import type { Fn } from '@eccentric-agent/utils';

// Fraction of the remaining distance closed per frame at ~60fps; snapping
// inside one line of the target keeps the eased value landing on an integer row.
const GLIDE_APPROACH_FRACTION = 0.4;
const GLIDE_SNAP_DISTANCE = 1;

export interface ScrollOverlayState {
  scrollTop: number;
  maxScroll: number;
  contentHeight: number;
  viewportHeight: number;
  scrollToBottom: () => void;
}

interface ScrollListProps {
  containerRef: RefObject<DOMElement | null>;
  children: ReactNode;
  followContent?: boolean;
  scrollTop?: number;
  onScrollTopChange?: (scrollTop: number) => void;
}

interface ScrollListContextValue {
  contentRef: RefObject<DOMElement | null>;
  scrollOffsetRef: RefObject<number>;
  overlayState: ScrollOverlayState;
}

const ScrollListContext = createContext<ScrollListContextValue | undefined>(
  undefined
);

function useScrollListContext(component: string): ScrollListContextValue {
  const context = useContext(ScrollListContext);

  if (isNil(context)) {
    throw new Error(`<${component}> must be rendered inside <ScrollList>.`);
  }

  return context;
}

function ScrollListRoot({
  containerRef,
  children,
  followContent = false,
  scrollTop: controlledScrollTop,
  onScrollTopChange,
}: ScrollListProps): ReactNode {
  const contentRef = useRef<DOMElement>(null);
  const scrollOffsetRef = useRef(0);
  const [ownScrollTop, setOwnScrollTop] = useState<number>(0);
  const [glider] = useState(() =>
    createGlider({
      approachFraction: GLIDE_APPROACH_FRACTION,
      snapDistance: GLIDE_SNAP_DISTANCE,
    })
  );
  const isPinnedToBottom = useRef<boolean>(true);
  const isGlideInProgress = useRef<boolean>(false);
  const glideIntervalRef = useRef<Nullable<NodeJS.Timeout>>(undefined);
  const scrollToRef = useRef<Fn<[next: number]>>(() => undefined);
  const glideTickRef = useRef<() => void>(() => undefined);
  const externalScrollCommitRef = useRef<(value: number) => void>(
    () => undefined
  );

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
  // scrollTop is a row index, so it is always a whole number: wheel deltas
  // accumulate fractionally in the glider target and the eased display value is
  // floored when it is committed each frame.
  const scrollTop = isControlled
    ? Math.floor(controlledScrollTop)
    : followedScrollTop;

  const commitScrollTop = (value: number): void => {
    if (isControlled) {
      onScrollTopChange?.(value);
    } else {
      isPinnedToBottom.current = value >= maxScroll;
      setOwnScrollTop(value);
    }
  };

  const stopGlide = (): void => {
    isGlideInProgress.current = false;
    if (isNotNil(glideIntervalRef.current)) {
      clearInterval(glideIntervalRef.current);
      glideIntervalRef.current = undefined;
    }
  };

  const startGlide = (): void => {
    if (isNotNil(glideIntervalRef.current) || glider.hasArrived()) return;
    isGlideInProgress.current = true;
    glideIntervalRef.current = setInterval(
      () => glideTickRef.current(),
      FRAME_INTERVAL_MS
    );
  };

  const scrollTo = (next: number): void => {
    const bounded = Math.min(Math.max(next, 0), maxScroll);

    // Pinning must reflect where the glider actually is, not just where it is
    // heading: marking pinned from the target alone would let a glide starting
    // away from the bottom see the pin and snap instantly, skipping the easing.
    isPinnedToBottom.current =
      glider.current >= maxScroll && bounded >= maxScroll;
    glider.glideTo(bounded);
    startGlide();
  };

  useWheelScroll(containerRef, delta =>
    scrollToRef.current(glider.target + delta)
  );

  useEffect(() => {
    scrollToRef.current = scrollTo;
    externalScrollCommitRef.current = commitScrollTop;
  });

  useEffect(() => {
    // The tick reads fresh closures through the ref each frame, so content
    // growth (new maxScroll) is seen on the very next tick.
    glideTickRef.current = () => {
      // Content growing under a pinned view must jump to the new bottom, not
      // ease toward a target that is already stale.
      if (isPinnedToBottom.current) {
        glider.snapTo(maxScroll);
      } else {
        glider.advance();
      }
      commitScrollTop(Math.floor(glider.current));
      if (glider.hasArrived()) stopGlide();
    };
  });

  useEffect(() => {
    // While a glide is running the render-derived scrollTop still trails the
    // eased value; snapping the target here would fight the animation, so only
    // the display offset mirror is kept up to date.
    if (isGlideInProgress.current) {
      scrollOffsetRef.current = scrollTop;
      return;
    }
    // Outside a glide this effect owns external scroll changes (controlled prop
    // updates, follow-content growth, maxScroll shrinking): jump the glider and
    // the display straight to the rendered value.
    if (scrollTop !== Math.floor(glider.target)) {
      glider.snapTo(scrollTop);
      externalScrollCommitRef.current(scrollTop);
    }
    scrollOffsetRef.current = scrollTop;
  }, [scrollTop, glider]);

  useEffect(() => stopGlide, []);

  const overlayState: ScrollOverlayState = {
    scrollTop,
    maxScroll,
    contentHeight: contentMetrics.clientHeight,
    viewportHeight: containerMetrics.clientHeight,
    scrollToBottom: () => scrollTo(maxScroll),
  };

  const contextValue: ScrollListContextValue = {
    contentRef,
    scrollOffsetRef,
    overlayState,
  };

  return (
    <ScrollListContext.Provider value={contextValue}>
      {children}
    </ScrollListContext.Provider>
  );
}

function ScrollListContent({ children }: { children: ReactNode }): ReactNode {
  const { contentRef, scrollOffsetRef, overlayState } =
    useScrollListContext('ScrollList.Content');

  return (
    <ScrollOffsetProvider offset={scrollOffsetRef}>
      <Box
        ref={contentRef}
        contentOffsetY={overlayState.scrollTop}
        flexDirection="column"
        alignItems="flex-start"
        flexShrink={0}
      >
        {children}
      </Box>
    </ScrollOffsetProvider>
  );
}

function ScrollListOverlay({
  children,
}: {
  children: (state: ScrollOverlayState) => ReactNode;
}): ReactNode {
  const { overlayState } = useScrollListContext('ScrollList.Overlay');

  return (
    // The overlay sits outside the ScrollOffsetProvider on purpose: it is
    // painted without the content offset, so Button hit-testing must see
    // an offset of 0 for its fixed viewport position.
    <Box
      position="absolute"
      left={0}
      right={0}
      bottom={0}
      justifyContent="center"
      flexShrink={0}
    >
      {children(overlayState)}
    </Box>
  );
}

export const ScrollList = {
  Root: ScrollListRoot,
  Content: ScrollListContent,
  Overlay: ScrollListOverlay,
};

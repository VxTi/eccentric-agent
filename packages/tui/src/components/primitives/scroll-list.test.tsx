import { describe, expect, it, vi } from 'vitest';
import { Box, render, Text } from 'ink';

const boxMetricsStub = vi.hoisted(() => ({
  containerRef: { current: null },
  container: { clientHeight: 10 },
  content: { clientHeight: 40 },
}));

// `useBoxMetrics` is keyed by ref identity: the test-owned container ref gets
// the container metrics, every other ref (ScrollList's internal content ref)
// gets the content metrics.
vi.mock('ink', async importOriginal => {
  const actual = await importOriginal<typeof import('ink')>();

  return {
    ...actual,
    useBoxMetrics: (ref: unknown) =>
      ref === boxMetricsStub.containerRef
        ? boxMetricsStub.container
        : boxMetricsStub.content,
  };
});

// The hooks barrel reaches the agent graph, whose circular imports crash
// class evaluation from a unit test; wheel input is irrelevant here.
vi.mock('../../hooks', () => ({
  useWheelScroll: () => undefined,
}));

import { ScrollList } from './scroll-list';
import type { ScrollOverlayState } from './scroll-list';
import {
  captureRenderedScreen,
  mockFrameCapture,
  toFrameLines,
  waitForFrame,
} from '../../__testutils__/frame-capture';

const CONTENT_LINE_COUNT = 40;

function buildContentLines(): string[] {
  return Array.from(
    { length: CONTENT_LINE_COUNT },
    (_, index) => `content line ${index + 1}`
  );
}

function renderScrollList(
  captureOverlayState: (state: ScrollOverlayState) => void
): ReturnType<typeof render> {
  return render(
    <Box height={10} flexDirection="column">
      <ScrollList.Root containerRef={boxMetricsStub.containerRef}>
        <ScrollList.Content>
          {buildContentLines().map(line => (
            <Text key={line}>{line}</Text>
          ))}
        </ScrollList.Content>
        <ScrollList.Overlay>
          {state => {
            captureOverlayState(state);
            return (
              <Text>{`overlay scrollTop=${state.scrollTop} maxScroll=${state.maxScroll}`}</Text>
            );
          }}
        </ScrollList.Overlay>
      </ScrollList.Root>
    </Box>,
    // CI sets CI=true, which makes ink default to non-interactive and buffer
    // frames instead of writing them to stdout — nothing for the capture to see.
    { exitOnCtrlC: false, patchConsole: false, interactive: true }
  );
}

describe('ScrollList.Overlay', () => {
  it(
    'receives the scroll metrics and commits the bottom offset on scrollToBottom',
    // The glide commits a full ink render per eased tick; a starved 2-core CI
    // runner can spend seconds per render, so both frame waits need far more
    // headroom than the default 10s.
    { timeout: 90000 },
    async () => {
      let overlayState: ScrollOverlayState | undefined;
      const capture = mockFrameCapture({ rows: 50, columns: 80 });

      const instance = renderScrollList(state => {
        overlayState = state;
      });
      using screen = captureRenderedScreen(instance, capture);
      await waitForFrame(
        screen,
        lines => lines.some(line => line.includes('overlay scrollTop=0')),
        'the overlay at the top offset',
        { timeout: 30000 }
      );

      expect(overlayState).toEqual({
        scrollTop: 0,
        maxScroll: 30,
        contentHeight: 40,
        viewportHeight: 10,
        scrollToBottom: expect.any(Function),
      });

      overlayState?.scrollToBottom();

      await waitForFrame(
        screen,
        lines => lines.some(line => line.includes('overlay scrollTop=30')),
        'the overlay at the bottom offset',
        { timeout: 30000 }
      );

      expect(overlayState?.scrollTop).toBe(30);
    }
  );

  it(
    'eases through intermediate rendered offsets before settling at the bottom on scrollToBottom',
    { timeout: 90000 },
    async () => {
      let overlayState: ScrollOverlayState | undefined;
      const capture = mockFrameCapture({ rows: 50, columns: 80 });

      const instance = renderScrollList(state => {
        overlayState = state;
      });
      using screen = captureRenderedScreen(instance, capture);
      await waitForFrame(
        screen,
        lines => lines.some(line => line.includes('overlay scrollTop=0')),
        'the overlay at the top offset',
        { timeout: 30000 }
      );

      overlayState?.scrollToBottom();

      await waitForFrame(
        screen,
        lines => lines.some(line => line.includes('overlay scrollTop=30')),
        'the overlay at the bottom offset',
        { timeout: 30000 }
      );

      expect(overlayState?.scrollTop).toBe(30);

      // The glide must animate: the frame history is append-only, so once the
      // bottom frame has landed, every frame rendered on the way there is
      // guaranteed to be present. At least one offset strictly between the
      // start (0) and the target (maxScroll=30) must have been rendered before
      // the bottom was reached — a direct snap renders only 0 then 30.
      const renderedOffsets = screen
        .history()
        .flatMap(toFrameLines)
        .flatMap(line => [...line.matchAll(/overlay scrollTop=(\d+)/g)])
        .map(match => Number(match[1]));

      const firstBottomIndex = renderedOffsets.indexOf(30);
      expect(firstBottomIndex).toBeGreaterThan(-1);
      expect(
        renderedOffsets
          .slice(0, firstBottomIndex)
          .some(offset => offset > 0 && offset < 30)
      ).toBe(true);
    }
  );
});

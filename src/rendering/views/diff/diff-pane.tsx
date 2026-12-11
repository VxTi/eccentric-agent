import type { DiffMessagePart } from '../../../lib/types/messages';
import { Color } from '../../../lib/ui/colors';
import {
  type GitDiffEntry,
  linesChangedToString,
  useWheelScroll,
} from '../../hooks';
import { Box, type DOMElement, Text } from 'ink';
import { type RefObject, type ReactNode, memo } from 'react';
import { diffLines } from '../../terminal-markdown-renderer/markdown-renderer';

const diffLinesCache = new WeakMap<DiffMessagePart, Map<number, string[]>>();

export function cachedDiffLines(
  part: DiffMessagePart,
  width: number
): string[] {
  let byWidth = diffLinesCache.get(part);
  if (!byWidth) {
    byWidth = new Map();
    diffLinesCache.set(part, byWidth);
  }
  let lines = byWidth.get(width);
  if (!lines) {
    lines = diffLines(part, width);
    byWidth.set(width, lines);
  }
  return lines;
}

export interface DiffPaneProps {
  entry: GitDiffEntry | undefined;
  scrollTop: number;
  /** How many body lines fit below the heading row; 0 until measured. */
  lineCapacity: number;
  width: number;
  paneRef: RefObject<DOMElement | null>;
  onWheelDelta: (delta: number) => void;
}

// Memo boundary mirroring MemoizedChatMessage: scroll ticks re-render the
// screen subtree, and without this the pane would reconcile on unrelated
// state changes. Entry props are referentially stable between fetches.
export const DiffPane = memo(function DiffPane({
  entry,
  scrollTop,
  lineCapacity,
  width,
  paneRef,
  onWheelDelta,
}: DiffPaneProps): ReactNode {
  // Wheel events over the pane scroll within the open file only.
  useWheelScroll(paneRef, onWheelDelta);

  const isMeasured = lineCapacity > 0;
  const visibleLines =
    entry && isMeasured
      ? entryLines(entry, width).slice(scrollTop, scrollTop + lineCapacity)
      : [];

  return (
    <Box ref={paneRef} flexGrow={1} flexDirection="column" overflow="hidden">
      {entry && isMeasured && (
        <>
          <Text bold color={Color.FG}>
            {entry.filePath}
            {entry.linesChanged.hasValue() && (
              <Text color={Color.DISABLED_FG}>
                {`  ${linesChangedToString(entry.linesChanged.value())}`}
              </Text>
            )}
          </Text>
          {visibleLines.map((line, index) => (
            <Text key={index} wrap="wrap">
              {line}
            </Text>
          ))}
        </>
      )}
    </Box>
  );
});

export function entryLines(entry: GitDiffEntry, width: number): string[] {
  return entry.parts.flatMap(part => cachedDiffLines(part, width));
}

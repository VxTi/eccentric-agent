import type { DiffMessagePart } from '../../../lib/types/messages';
import type { Optional } from '../../../lib/optional';
import { isNonEmptyArray } from '@vxti/typed';
import { Box, type DOMElement, Text, useWindowSize } from 'ink';
import { type ReactNode, memo, useRef } from 'react';
import { KeyCombination } from '../../../lib/constants';
import { exitApp } from '../../../lib/state';
import { Color } from '../../../lib/ui/colors';
import { useAppView } from '../../context/app-view-context';
import { type GitDiffEntry, useGitDiff, useKeyPress } from '../../hooks';
import { diffLines } from '../../terminal-markdown-renderer/markdown-renderer';
import { ScrollList } from '../primitives/scroll-list';
import { TextButton } from '../primitives/text-button';

export function DiffScreen(): ReactNode {
  const { rows, columns } = useWindowSize();
  const { closeView } = useAppView();
  const scrollAreaRef = useRef<DOMElement>(null);

  const { files, loading, failed } = useGitDiff();

  useKeyPress(event => {
    // The chat input's Ctrl+C handling is inactive while this screen is open,
    // so the interrupt has to be raised here.
    if (event.isKeyCombinationPressed(KeyCombination.EXIT)) {
      event.stopPropagating();
      exitApp();
      return;
    }

    if (event.isKeyCombinationPressed(KeyCombination.CLOSE_SCREEN)) {
      event.stopPropagating();
      closeView();
    }
  });

  const width = columns - 4;

  return (
    <Box
      flexDirection="column"
      height={rows}
      width={columns}
      paddingX={2}
      paddingTop={1}
      backgroundColor={Color.BG}
    >
      <Box flexShrink={0} flexDirection="column">
        <Text bold color={Color.FG}>
          Diff
        </Text>
        <Text color={Color.DISABLED_FG}>
          Uncommitted changes in the repository. Scroll to review, close to
          return.
        </Text>
      </Box>

      <Box
        flexGrow={1}
        flexDirection="column"
        width="100%"
        minHeight={0}
        marginTop={1}
        overflow="hidden"
        ref={scrollAreaRef}
      >
        <ScrollList containerRef={scrollAreaRef}>
          <DiffBody
            files={files}
            loading={loading}
            failed={failed}
            width={width}
          />
        </ScrollList>
      </Box>
      <TextButton
        label={`${KeyCombination.CLOSE_SCREEN} close`}
        onPress={closeView}
      />
    </Box>
  );
}

function DiffBody({
  files,
  loading,
  failed,
  width,
}: {
  files: GitDiffEntry[];
  loading: boolean;
  failed: boolean;
  width: number;
}): ReactNode {
  if (loading) {
    return <Text color={Color.DISABLED_FG}>Loading diff…</Text>;
  }

  if (failed) {
    return <Text color={Color.DISABLED_FG}>Git diff unavailable.</Text>;
  }

  if (!isNonEmptyArray(files)) {
    return <Text color={Color.DISABLED_FG}>No uncommitted changes.</Text>;
  }

  return files.map(file => (
    <MemoizedFileDiff
      key={file.filePath}
      filePath={file.filePath}
      parts={file.parts}
      summary={file.summary}
      width={width}
    />
  ));
}

// Memo boundary mirroring MemoizedChatMessage: scroll ticks re-render the
// ScrollList subtree, and without this every wheel frame would reconcile the
// full diff. Entry props are referentially stable between fetches.
const MemoizedFileDiff = memo(FileDiff);

function FileDiff({
  filePath,
  parts,
  summary,
  width,
}: {
  filePath: string;
  parts: DiffMessagePart[];
  summary: Optional<string>;
  width: number;
}): ReactNode {
  return (
    <Box flexDirection="column" flexShrink={1} marginBottom={1}>
      <Text bold color={Color.FG}>
        {filePath}
        {summary.hasValue && (
          <Text color={Color.DISABLED_FG}>{`  ${summary.value()}`}</Text>
        )}
      </Text>
      {parts.map((part, index) => (
        <DiffLines key={index} part={part} width={width} />
      ))}
    </Box>
  );
}

function DiffLines({
  part,
  width,
}: {
  part: DiffMessagePart;
  width: number;
}): ReactNode {
  // One Text per diff block, not per line: a large diff renders thousands of
  // rows, and per-line elements made the initial paint take seconds.
  return (
    <Box flexDirection="column" flexShrink={1}>
      <Text wrap="wrap">{cachedDiffBlock(part, width)}</Text>
    </Box>
  );
}

// Rendered blocks are kept at module scope so a remount (e.g. after the diff
// screen closes) reuses the expensive syntax-highlighted output instead of
// recomputing it; the WeakMap drops entries once a part is garbage-collected.
const diffBlockCache = new WeakMap<DiffMessagePart, Map<number, string>>();

export function cachedDiffBlock(part: DiffMessagePart, width: number): string {
  let blocksByWidth = diffBlockCache.get(part);

  if (!blocksByWidth) {
    blocksByWidth = new Map();
    diffBlockCache.set(part, blocksByWidth);
  }

  const cached = blocksByWidth.get(width);
  if (cached !== undefined) return cached;

  const block = diffLines(part, width).join('\n');
  blocksByWidth.set(width, block);
  return block;
}

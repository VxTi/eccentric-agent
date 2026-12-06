import type { DiffMessagePart } from '../../../lib/types/messages';
import type { SideBySideDiff } from '../../../lib/utils/diff-utils';
import { isNonEmptyArray, isNotNil } from '@vxti/typed';
import { Box, type DOMElement, Text, useWindowSize } from 'ink';
import { type ReactNode, memo, useMemo, useRef } from 'react';
import { KeyCombination } from '../../../lib/constants';
import { exitApp } from '../../../lib/state';
import { Color } from '../../../lib/ui/colors';
import { useAppView } from '../../context/app-view-context';
import { useKeyPress } from '../../hooks';
import { diffLines } from '../../terminal-markdown-renderer/markdown-renderer';
import { ScrollList } from '../primitives/scroll-list';
import { TextButton } from '../primitives/text-button';
import { type GitDiffEntry, useGitDiff } from './use-git-diff';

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
  width,
}: {
  filePath: string;
  parts: DiffMessagePart[];
  width: number;
}): ReactNode {
  const summary = diffSummary(parts.flatMap(part => part.rows));

  return (
    <Box flexDirection="column" flexShrink={1} marginBottom={1}>
      <Text bold color={Color.FG}>
        {filePath}
        {isNotNil(summary) && (
          <Text color={Color.DISABLED_FG}>{`  ${summary}`}</Text>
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
  const block = useMemo(() => diffLines(part, width).join('\n'), [part, width]);

  return (
    <Box flexDirection="column" flexShrink={1}>
      <Text wrap="wrap">{block}</Text>
    </Box>
  );
}

function diffSummary(rows: SideBySideDiff[]): string | undefined {
  let added = 0;
  let removed = 0;

  for (const [before, after] of rows) {
    if (before.added || after.added) added++;
    if (before.removed || after.removed) removed++;
  }

  if (added === 0 && removed === 0) return undefined;

  return `+${added} −${removed}`;
}

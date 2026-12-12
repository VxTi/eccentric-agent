import type { Optional } from '../../../lib/optional';
import { type GitDiffEntry, linesChangedToString } from '../../hooks';
import { ellipsize, Position, stripAnsi } from '@/utils';
import { isNonEmptyArray } from '@vxti/typed';
import { Box, type DOMElement, Text, useBoxMetrics } from 'ink';
import { memo, type ReactNode, useRef } from 'react';
import { LIST_ITEM_SELECTED_SYMBOL } from '../../../lib/constants';
import { optional } from '../../../lib/optional';
import { Color } from '../../../lib/ui/colors';
import { Button, useButtonState } from '../../components/primitives/button';
import { OptionalText } from '../../components/primitives/optional-text';

// Marker character plus the gaps around the path and summary columns.
const CHROME_WIDTH = 4;
const MIN_SUMMARY_WIDTH = 4;
const PATH_SUMMARY_GAP = 1;

export interface FileSidebarProps {
  files: GitDiffEntry[];
  loading: boolean;
  failed: boolean;
  width: number;
  selectedIndex: number;
  onSelect: (index: number) => void;
}

export function DiffFileSidebar({
  files,
  loading,
  failed,
  width,
  selectedIndex,
  onSelect,
}: FileSidebarProps): ReactNode {
  const containerRef = useRef<DOMElement>(null);
  const metrics = useBoxMetrics(containerRef);

  const visibleRows = Math.max(1, Math.floor(metrics.clientHeight));
  const top = Math.max(
    0,
    Math.min(selectedIndex - visibleRows + 1, selectedIndex)
  );

  if (!isNonEmptyArray(files)) {
    return <SidebarStatus loading={loading} failed={failed} />;
  }

  const visibleFiles = files.slice(top, top + visibleRows);

  return (
    <Box
      ref={containerRef}
      flexDirection="column"
      width={width}
      flexShrink={0}
      borderStyle="single"
      borderRightBackgroundColor={Color.BG}
      borderRightColor={Color.BORDER_FG}
      borderTop={false}
      borderBottom={false}
      borderLeft={false}
    >
      {visibleFiles.map((file, index) => (
        <MemoizedChangedFileListItem
          key={file.filePath}
          file={file}
          highlighted={top + index === selectedIndex}
          width={width}
          onPress={() => onSelect(top + index)}
        />
      ))}
    </Box>
  );
}

interface SidebarStatusProps {
  loading: boolean;
  failed: boolean;
}

function SidebarStatus({ loading, failed }: SidebarStatusProps): ReactNode {
  if (loading) {
    return <Text color={Color.DISABLED_FG}>Loading diff…</Text>;
  }
  if (failed) {
    return <Text color={Color.DISABLED_FG}>Git diff unavailable.</Text>;
  }
  return <Text color={Color.DISABLED_FG}>No uncommitted changes.</Text>;
}

interface FileRowProps {
  file: GitDiffEntry;
  highlighted: boolean;
  width: number;
  onPress: () => void;
}

const MemoizedChangedFileListItem = memo(ChangedFileListItem);

function ChangedFileListItem({
  file,
  highlighted,
  width,
  onPress,
}: FileRowProps): ReactNode {
  const { path, linesChanged } = getRowLayout(file, width);
  const { ref, hovering } = useButtonState();

  const color = highlighted ? Color.PRIMARY_FG : Color.FG;

  return (
    <Button
      ref={ref}
      backgroundColor={hovering ? Color.HOVER_BG : Color.BG}
      onMousePress={onPress}
      gap={1}
      flexShrink={0}
    >
      <Text color={color}>{highlighted ? LIST_ITEM_SELECTED_SYMBOL : ' '}</Text>
      <Text color={color}>{path}</Text>
      <OptionalText color={Color.DISABLED_FG}>{linesChanged}</OptionalText>
    </Button>
  );
}

interface RowLayout {
  path: string;
  linesChanged: Optional<string>;
}

function getRowLayout(entry: GitDiffEntry, width: number): RowLayout {
  const { filePath, linesChanged } = entry;
  const contentWidth = Math.max(0, width - CHROME_WIDTH);

  if (!linesChanged.hasValue()) {
    return {
      path: ellipsize(filePath, contentWidth, Position.START),
      linesChanged: optional(),
    };
  }

  const linesChangedText = linesChangedToString(linesChanged.value());

  const summaryWidth = stripAnsi(linesChangedText).length;
  const pathBudget = contentWidth - summaryWidth - PATH_SUMMARY_GAP;

  if (pathBudget < MIN_SUMMARY_WIDTH) {
    return {
      path: ellipsize(filePath, contentWidth, Position.START),
      linesChanged: optional(),
    };
  }

  return {
    path: ellipsize(filePath, pathBudget, Position.START),
    linesChanged: optional(linesChangedText),
  };
}

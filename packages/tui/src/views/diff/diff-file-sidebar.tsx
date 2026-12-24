import {
  type Optional,
  ellipsize,
  Position,
  stripAnsi,
  optional,
  Color,
} from '@eccentric-agent/utils';
import {
  type DiffLinesChanged,
  type GitDiffEntry,
  linesChangedToString,
} from '../../hooks';
import { isNonEmptyArray } from '@vxti/typed';
import { Box, type DOMElement, Text, useBoxMetrics } from 'ink';
import { memo, type ReactNode, useMemo, useRef } from 'react';
import { LIST_ITEM_SELECTED_SYMBOL } from '../../constants';
import { makeFileTreeRows, type TreeRow } from './file-tree';
import {
  Button,
  useButtonState,
  OptionalText,
} from '../../components/primitives';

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

  const rows = useMemo(() => makeFileTreeRows(files), [files]);

  const visibleRows = Math.max(1, Math.floor(metrics.clientHeight));
  const selectedRowPosition = rows.findIndex(
    row => row.kind === 'file' && row.fileIndex === selectedIndex
  );
  const focusedRow = selectedRowPosition === -1 ? 0 : selectedRowPosition;
  const top = Math.max(0, Math.min(focusedRow - visibleRows + 1, focusedRow));

  if (!isNonEmptyArray(files)) {
    return <SidebarStatus loading={loading} failed={failed} />;
  }

  const visibleTreeRows = rows.slice(top, top + visibleRows);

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
      {visibleTreeRows.map(row => (
        <FileListItem
          key={row.filePath}
          row={row}
          files={files}
          selectedIndex={selectedIndex}
          width={width}
          onSelect={onSelect}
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

interface FileListItemProps {
  row: TreeRow;
  files: GitDiffEntry[];
  selectedIndex: number;
  width: number;
  onSelect: (index: number) => void;
}

function FileListItem({
  row,
  files,
  selectedIndex,
  width,
  onSelect,
}: FileListItemProps): ReactNode {
  const { prefix, label } = row;
  if (row.kind === 'directory') {
    return <MemoizedDirectoryRow label={label} prefix={prefix} />;
  }

  const fileIndex = row.fileIndex;
  const entry = files[fileIndex];
  if (!entry) return;

  return (
    <MemoizedChangedFileListItem
      label={label}
      prefix={prefix}
      linesChanged={entry.linesChanged}
      highlighted={fileIndex === selectedIndex}
      width={width}
      onPress={() => onSelect(fileIndex)}
    />
  );
}

interface FileRowProps {
  label: string;
  prefix: string;
  linesChanged: Optional<DiffLinesChanged>;
  highlighted: boolean;
  width: number;
  onPress: () => void;
}

const MemoizedChangedFileListItem = memo(ChangedFileListItem);

function ChangedFileListItem({
  label,
  prefix,
  linesChanged,
  highlighted,
  width,
  onPress,
}: FileRowProps): ReactNode {
  const { path, linesChanged: summary } = getRowLayout(
    label,
    linesChanged,
    prefix.length,
    width
  );
  const { ref, hovering } = useButtonState();

  const color = highlighted ? Color.PRIMARY_FG : Color.FG;

  return (
    <Button
      ref={ref}
      backgroundColor={
        highlighted ? Color.PRIMARY_BG : hovering ? Color.HOVER_BG : Color.BG
      }
      onMousePress={onPress}
      gap={1}
      flexShrink={0}
    >
      <Text color={color}>{highlighted ? LIST_ITEM_SELECTED_SYMBOL : ' '}</Text>
      <Text color={color}>
        {prefix}
        {path}
      </Text>
      <OptionalText color={Color.DISABLED_FG}>{summary}</OptionalText>
    </Button>
  );
}

interface DirectoryRowProps {
  label: string;
  prefix: string;
}

const MemoizedDirectoryRow = memo(DirectoryRow);

function DirectoryRow({ label, prefix }: DirectoryRowProps): ReactNode {
  return (
    <Box flexShrink={0} gap={1}>
      <Text> </Text>
      <Text color={Color.DISABLED_FG}>
        {prefix}
        {label}
      </Text>
    </Box>
  );
}

interface RowLayout {
  path: string;
  linesChanged: Optional<string>;
}

function getRowLayout(
  label: string,
  linesChanged: Optional<DiffLinesChanged>,
  prefixLength: number,
  width: number
): RowLayout {
  const contentWidth = Math.max(0, width - CHROME_WIDTH - prefixLength);

  if (!linesChanged.hasValue()) {
    return {
      path: ellipsize(label, contentWidth, Position.START),
      linesChanged: optional(),
    };
  }

  const linesChangedText = linesChangedToString(linesChanged.value());

  const summaryWidth = stripAnsi(linesChangedText).length;
  const pathBudget = contentWidth - summaryWidth - PATH_SUMMARY_GAP;

  if (pathBudget < MIN_SUMMARY_WIDTH) {
    return {
      path: ellipsize(label, contentWidth, Position.START),
      linesChanged: optional(),
    };
  }

  return {
    path: ellipsize(label, pathBudget, Position.START),
    linesChanged: optional(linesChangedText),
  };
}

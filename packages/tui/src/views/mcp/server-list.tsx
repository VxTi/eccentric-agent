import type { McpEntryStatus, McpServerEntry } from './use-mcp-entries';
import { LIST_ITEM_SELECTED_SYMBOL } from '../../../lib/constants';
import { isNonEmptyArray } from '@vxti/typed';
import { Box, Text, useWindowSize } from 'ink';
import { type ReactNode, memo } from 'react';
import { StatusFlag } from '../../../lib/agent/agent-base';
import { Color } from '../../../lib/ui/colors';
import { ellipsize, Position } from '@/utils/string-utils';
import { useAgentStatus, useKeyPress } from '../../hooks';
import { Button, useButtonState } from '../../components/primitives';
import { VIEW_CHROME_ROWS } from './mcp-screen-wrapper';

const LEFT_PANE_PERCENT = 45;
const MARKER_WIDTH = 2;
const MIN_SUFFIX_WIDTH = 12;

const STATUS_MARKERS: Record<McpEntryStatus, string> = {
  loaded: '●',
  failed: '✗',
  disabled: '○',
};

const STATUS_COLORS: Record<McpEntryStatus, string> = {
  loaded: Color.SUCCESS_FG,
  failed: Color.ERROR_FG,
  disabled: Color.DISABLED_FG,
};

export interface ServerListProps {
  entries: McpServerEntry[];
  selectedIndex: number;
  onSelect: (index: number) => void;
}

export function ServerList({
  entries,
  selectedIndex,
  onSelect,
}: ServerListProps): ReactNode {
  const { rows, columns } = useWindowSize();
  const status = useAgentStatus();

  const loadingServers = status.has(StatusFlag.LOADING_MCPS);
  const loadFailed = status.has(StatusFlag.ERROR_LOADING_MCPS);

  const listRows = Math.max(1, rows - VIEW_CHROME_ROWS);
  const leftTop = Math.max(
    0,
    Math.min(selectedIndex - listRows + 1, selectedIndex)
  );
  const leftPaneWidth = Math.floor((columns * LEFT_PANE_PERCENT) / 100);

  useKeyPress(event => {
    if (entries.length === 0) return;

    if (event.key.upArrow) {
      event.stopPropagating();
      onSelect((selectedIndex - 1 + entries.length) % entries.length);
      return;
    }

    if (event.key.downArrow) {
      event.stopPropagating();
      onSelect((selectedIndex + 1) % entries.length);
    }
  });

  return (
    <Box flexDirection="column" width={`${LEFT_PANE_PERCENT}%`}>
      {isNonEmptyArray(entries) ? (
        entries
          .slice(leftTop, leftTop + listRows)
          .map((entry, index) => (
            <McpServerRow
              key={entry.name}
              entry={entry}
              highlighted={leftTop + index === selectedIndex}
              width={leftPaneWidth}
              onPress={() => onSelect(leftTop + index)}
            />
          ))
      ) : (
        <EmptyServerList
          loadingServers={loadingServers}
          loadFailed={loadFailed}
        />
      )}
    </Box>
  );
}

interface EmptyServerListProps {
  loadingServers: boolean;
  loadFailed: boolean;
}

export function EmptyServerList({
  loadingServers,
  loadFailed,
}: EmptyServerListProps): ReactNode {
  if (loadingServers) {
    return <Text color={Color.DISABLED_FG}>Loading MCP servers…</Text>;
  }
  if (loadFailed) {
    return <Text color={Color.ERROR_FG}>MCP servers failed to load.</Text>;
  }
  return <Text color={Color.DISABLED_FG}>No MCP servers are configured.</Text>;
}

interface ServerRowProps {
  entry: McpServerEntry;
  highlighted: boolean;
  width: number;
  onPress: () => void;
}

const McpServerRow = memo(function McpServerRow({
  entry,
  highlighted,
  width,
  onPress,
}: ServerRowProps): ReactNode {
  const disabled = entry.status === 'disabled';
  const emphasized = highlighted && !disabled;

  const color = serverNameColor(disabled, emphasized);

  const { ref, hovering } = useButtonState();

  return (
    <Button
      ref={ref}
      backgroundColor={hovering ? Color.HOVER_BG : Color.BG}
      onMousePress={onPress}
      gap={1}
      flexShrink={0}
    >
      <Text color={emphasized ? Color.PRIMARY_FG : Color.DISABLED_FG}>
        {emphasized ? LIST_ITEM_SELECTED_SYMBOL : ' '}
      </Text>
      <Text color={STATUS_COLORS[entry.status]}>
        {STATUS_MARKERS[entry.status]}
      </Text>
      <Text color={color}>{entry.name}</Text>
      <Text dimColor color={Color.DISABLED_FG}>
        {statusSuffix(entry, width)}
      </Text>
    </Button>
  );
});

function serverNameColor(disabled: boolean, emphasized: boolean): string {
  if (disabled) return Color.DISABLED_FG;
  return emphasized ? Color.PRIMARY_FG : Color.FG;
}

function statusSuffix(entry: McpServerEntry, width: number): string {
  if (entry.status === 'disabled') return 'disabled in mcp.json';

  if (entry.status === 'failed') {
    const reason = `failed: ${collapseWhitespace(entry.failure ?? '')}`;
    const budget = Math.max(
      MIN_SUFFIX_WIDTH,
      width - entry.name.length - MARKER_WIDTH
    );
    return ellipsize(reason, budget, Position.END);
  }

  if (!isNonEmptyArray(entry.tools)) return 'no tools';
  return `${entry.tools.length} tools`;
}

function collapseWhitespace(value: string): string {
  return value.trim().replace(/\s+/g, ' ');
}

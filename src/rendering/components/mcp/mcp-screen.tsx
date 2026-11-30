import { isNil, isNonEmptyArray, isNonEmptyString } from '@vxti/typed';
import { Box, type DOMElement, Text, useInput, useWindowSize } from 'ink';
import { type ReactNode, type RefObject, useRef, useState } from 'react';
import { StatusFlag } from '../../../lib/agent/agent-base';
import type { McpTool } from '../../../lib/agent/mcp/mcp';
import { Color } from '../../../lib/constants';
import { useAppSelector } from '../../../lib/state';
import { ellipsize, Position } from '../../../lib/utils/string-utils';
import { useAppView } from '../../context/app-view-context';
import { useAgentStatus } from '../../hooks';
import { Button, useButtonState } from '../primitives/button';
import { ScrollList } from '../primitives/scroll-list';
import {
  type McpEntryStatus,
  type McpServerEntry,
  useMcpEntries,
} from './use-mcp-entries';

enum McpView {
  SERVER_LIST = 'server-list',
  TOOL_DETAILS = 'tool-details',
}

const LEFT_PANE_PERCENT = 45;
const MARKER_WIDTH = 2;
const MIN_SUFFIX_WIDTH = 12;
const VIEW_CHROME_ROWS = 6;
const DETAIL_CHROME_ROWS = 3;

const STATUS_MARKERS: Record<McpEntryStatus, string> = {
  loaded: '●',
  failed: '✗',
  disabled: '○',
};

const STATUS_COLORS: Record<McpEntryStatus, string> = {
  loaded: 'green',
  failed: 'red',
  disabled: 'gray',
};

export function McpScreen(): ReactNode {
  const { rows, columns } = useWindowSize();
  const { controller } = useAppSelector(state => state.app);
  const { closeView } = useAppView();
  const { entries, loading } = useMcpEntries();
  const status = useAgentStatus();

  const loadingServers = status.has(StatusFlag.LOADING_MCPS);
  const loadFailed = status.has(StatusFlag.ERROR_LOADING_MCPS);

  const [view, setView] = useState<McpView>(McpView.SERVER_LIST);
  const [selected, setSelected] = useState<number>(0);
  const [detailTop, setDetailTop] = useState<number>(0);
  const detailContainerRef = useRef<DOMElement>(null);

  const selectedIndex = clampIndex(selected, entries.length);
  const selectedEntry = entries[selectedIndex];
  const listRows = Math.max(1, rows - VIEW_CHROME_ROWS);
  const detailRows = Math.max(1, listRows - DETAIL_CHROME_ROWS);
  const maxDetailScroll = Math.max(
    0,
    (selectedEntry?.tools.length ?? 0) - detailRows
  );
  const leftPaneWidth = Math.floor((columns * LEFT_PANE_PERCENT) / 100);
  const leftTop = Math.max(
    0,
    Math.min(selectedIndex - listRows + 1, selectedIndex)
  );
  const detailTopClamped = Math.min(detailTop, maxDetailScroll);

  const stepServers = (step: 1 | -1): void => {
    if (entries.length === 0) return;
    setSelected(prev => (prev + step + entries.length) % entries.length);
    setDetailTop(0);
  };

  const stepDetail = (step: 1 | -1): void => {
    setDetailTop(prev =>
      Math.min(Math.max(0, prev + step * detailRows), maxDetailScroll)
    );
  };

  useInput((inputChar, key) => {
    // The chat input's Ctrl+C handling is inactive while this screen is open,
    // so the interrupt has to be raised here.
    if (key.ctrl && inputChar === 'c') {
      controller.abort();
      return;
    }

    if (key.escape) {
      if (view === McpView.TOOL_DETAILS) setView(McpView.SERVER_LIST);
      else closeView();
      return;
    }

    if (view === McpView.TOOL_DETAILS) return;

    if (inputChar === '[') {
      stepDetail(-1);
      return;
    }

    if (inputChar === ']') {
      stepDetail(1);
      return;
    }

    if (key.upArrow) {
      stepServers(-1);
      return;
    }

    if (key.downArrow) {
      stepServers(1);
      return;
    }

    if ((key.return || key.tab) && selectedEntry?.status === 'loaded') {
      setView(McpView.TOOL_DETAILS);
    }
  });

  if (view === McpView.TOOL_DETAILS && !isNil(selectedEntry)) {
    return (
      <ToolsView
        key={selectedEntry.name}
        entry={selectedEntry}
        loading={loading}
        rows={rows}
        columns={columns}
      />
    );
  }

  return (
    <McpScreenWrapper
      rows={rows}
      columns={columns}
      title="MCP Servers"
      subtitle="Loaded, failed and disabled MCP servers. Select a server to inspect its tools."
    >
      <Box flexGrow={1} gap={2} marginTop={1}>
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
                />
              ))
          ) : (
            <EmptyServerList
              loadingServers={loadingServers}
              loadFailed={loadFailed}
            />
          )}
        </Box>
        <Box
          ref={detailContainerRef}
          flexGrow={1}
          flexDirection="column"
          borderBackgroundColor={Color.BG}
          borderStyle="round"
          borderColor="gray"
          paddingX={1}
          overflow="hidden"
        >
          {isNil(selectedEntry) ? (
            <EmptyServerList
              loadingServers={loadingServers}
              loadFailed={loadFailed}
            />
          ) : (
            <>
              <Text bold>{selectedEntry.name}</Text>
              <ServerListView
                entry={selectedEntry}
                loading={loading}
                top={detailTopClamped}
                onScrollTopChange={setDetailTop}
                containerRef={detailContainerRef}
              />
            </>
          )}
        </Box>
      </Box>
      <Text color="gray">
        {'↑/↓ navigate • [ / ] detail • enter tools • esc close'}
      </Text>
    </McpScreenWrapper>
  );
}

interface ToolsViewProps {
  entry: McpServerEntry;
  loading: boolean;
  rows: number;
  columns: number;
}

function ToolsView({
  entry,
  loading,
  rows,
  columns,
}: ToolsViewProps): ReactNode {
  const [toolIndex, setToolIndex] = useState<number>(0);
  const [scrollTop, setScrollTop] = useState<number>(0);
  const containerRef = useRef<DOMElement>(null);

  const { tools } = entry;
  const listRows = Math.max(1, rows - VIEW_CHROME_ROWS);
  const maxScroll = Math.max(0, tools.length - listRows);
  const highlightedIndex = Math.min(toolIndex, tools.length - 1);

  const stepTools = (step: 1 | -1): void => {
    if (tools.length === 0) return;

    const next = Math.min(Math.max(0, toolIndex + step), tools.length - 1);
    setToolIndex(next);

    if (next < scrollTop) setScrollTop(Math.min(next, maxScroll));
    else if (next >= scrollTop + listRows)
      setScrollTop(Math.min(next - listRows + 1, maxScroll));
  };

  useInput((_, key) => {
    if (key.upArrow) stepTools(-1);
    else if (key.downArrow) stepTools(1);
  });

  return (
    <McpScreenWrapper
      rows={rows}
      columns={columns}
      title={`MCP ${entry.name}`}
      subtitle="Tools exposed by this MCP server."
    >
      <Box
        ref={containerRef}
        flexGrow={1}
        flexDirection="column"
        marginTop={1}
        overflow="hidden"
      >
        <ScrollList
          containerRef={containerRef}
          scrollTop={scrollTop}
          onScrollTopChange={setScrollTop}
        >
          {isNonEmptyArray(tools) ? (
            tools.map((tool, index) => (
              <ToolDetailItem
                key={tool.name}
                tool={tool}
                highlighted={index === highlightedIndex}
              />
            ))
          ) : loading ? (
            <Text color="gray">Loading tools…</Text>
          ) : (
            <Text color="gray">This server exposes no tools.</Text>
          )}
        </ScrollList>
      </Box>
      <Text color="gray">{'↑/↓ scroll • esc back'}</Text>
    </McpScreenWrapper>
  );
}

function clampIndex(index: number, length: number): number {
  if (length === 0) return 0;
  return Math.min(Math.max(0, index), length - 1);
}

interface EmptyServerListProps {
  loadingServers: boolean;
  loadFailed: boolean;
}

function EmptyServerList({
  loadingServers,
  loadFailed,
}: EmptyServerListProps): ReactNode {
  if (loadingServers) return <Text color="gray">Loading MCP servers…</Text>;
  if (loadFailed) return <Text color="red">MCP servers failed to load.</Text>;
  return <Text color="gray">No MCP servers are configured.</Text>;
}

interface ScreenProps {
  rows: number;
  columns: number;
  title: string;
  subtitle?: string;
  children: ReactNode;
}

function McpScreenWrapper({
  rows,
  columns,
  title,
  subtitle,
  children,
}: ScreenProps): ReactNode {
  return (
    <Box
      flexShrink={0}
      flexDirection="column"
      height={rows}
      width={columns}
      paddingX={2}
      paddingTop={1}
      backgroundColor={Color.BG}
    >
      <Box flexDirection="column">
        <Text bold color="whiteBright">
          {title}
        </Text>
        {isNonEmptyString(subtitle) && <Text color="gray">{subtitle}</Text>}
      </Box>
      {children}
    </Box>
  );
}

interface ServerDetailProps {
  entry: McpServerEntry;
  loading: boolean;
  top: number;
  onScrollTopChange: (top: number) => void;
  containerRef: RefObject<DOMElement | null>;
}

function ServerListView({
  entry,
  loading,
  top,
  onScrollTopChange,
  containerRef,
}: ServerDetailProps): ReactNode {
  if (entry.status === 'failed') {
    return <Text color={Color.ERROR_FG}>{entry.failure}</Text>;
  }

  if (entry.status === 'disabled') {
    return (
      <Text color={Color.DISABLED_FG}>
        This server is disabled in mcp.json.
      </Text>
    );
  }

  if (loading) return <Text color={Color.DISABLED_FG}>Loading tools…</Text>;

  if (!isNonEmptyArray(entry.tools)) {
    return <Text color={Color.DISABLED_FG}>This server exposes no tools.</Text>;
  }

  return (
    <ScrollList
      containerRef={containerRef}
      scrollTop={top}
      onScrollTopChange={onScrollTopChange}
    >
      {entry.tools.map((tool, i) => (
        <Text color={Color.FG} bold key={`${tool.name}-${i}`}>
          {tool.name}
        </Text>
      ))}
    </ScrollList>
  );
}

interface ServerRowProps {
  entry: McpServerEntry;
  highlighted: boolean;
  width: number;
}

function McpServerRow({
  entry,
  highlighted,
  width,
}: ServerRowProps): ReactNode {
  const disabled = entry.status === 'disabled';
  const emphasized = highlighted && !disabled;

  const color =
    Color[disabled ? 'DISABLED_FG' : emphasized ? 'PRIMARY_FG' : 'FG'];

  const { ref, hovering } = useButtonState();

  return (
    <Button
      ref={ref}
      backgroundColor={hovering ? Color.HOVER_BG : Color.BG}
      gap={1}
    >
      <Text color={emphasized ? Color.PRIMARY_FG : Color.DISABLED_FG}>
        {emphasized ? '❯' : ' '}
      </Text>
      <Text color={STATUS_COLORS[entry.status]}>
        {STATUS_MARKERS[entry.status]}
      </Text>
      <Text color={color}>{entry.name}</Text>
      <Text dimColor color="gray">
        {statusSuffix(entry, width)}
      </Text>
    </Button>
  );
}

function ToolDetailItem({
  tool,
  highlighted,
}: {
  tool: McpTool;
  highlighted: boolean;
}): ReactNode {
  return (
    <Box flexDirection="column">
      <Text color={highlighted ? Color.PRIMARY_FG : Color.FG} bold>
        {tool.name}
      </Text>
      {isNonEmptyString(tool.description) && (
        <Text color={Color.DISABLED_FG}>{tool.description}</Text>
      )}
    </Box>
  );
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

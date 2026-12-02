import { isNil, isNonEmptyArray, isNonEmptyString } from '@vxti/typed';
import { Box, type DOMElement, Text, useInput, useWindowSize } from 'ink';
import {
  type ReactNode,
  type RefObject,
  useMemo,
  useRef,
  useState,
} from 'react';
import { StatusFlag } from '../../../lib/agent/agent-base';
import type { McpTool } from '../../../lib/agent/mcp/mcp';
import { exitApp } from '../../../lib/state';
import { Color } from '../../../lib/ui/colors';
import { abbreviatePath, getProjectRoot } from '../../../lib/utils/fs';
import { ellipsize, Position } from '../../../lib/utils/string-utils';
import { useAppView } from '../../context/app-view-context';
import { useAgentStatus } from '../../hooks';
import { Button, useButtonState } from '../primitives/button';
import { ScrollList } from '../primitives/scroll-list';
import { DotSeparator } from '../primitives/separator';
import { TextButton } from '../primitives/text-button';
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
const VIEW_CHROME_ROWS = 5;
const PANE_BORDER_ROWS = 2;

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

export function McpScreen(): ReactNode {
  const { rows, columns } = useWindowSize();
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
  const detailHeaderRows =
    1 + (isNonEmptyString(selectedEntry?.sourcePath) ? 1 : 0);
  const detailRows = Math.max(
    1,
    listRows - PANE_BORDER_ROWS - detailHeaderRows
  );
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

  const openSelectedTools = (): void => {
    if (selectedEntry?.status === 'loaded') setView(McpView.TOOL_DETAILS);
  };

  const selectServer = (index: number): void => {
    if (index === selectedIndex) {
      openSelectedTools();
      return;
    }
    setSelected(index);
    setDetailTop(0);
  };

  useInput((inputChar, key) => {
    // The chat input's Ctrl+C handling is inactive while this screen is open,
    // so the interrupt has to be raised here.
    if (key.ctrl && inputChar === 'c') {
      exitApp();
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

    if (key.return || key.tab) openSelectedTools();
  });

  if (view === McpView.TOOL_DETAILS && !isNil(selectedEntry)) {
    return (
      <McpToolOverviewScreen
        key={selectedEntry.name}
        entry={selectedEntry}
        loading={loading}
        rows={rows}
        columns={columns}
        setView={setView}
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
      <Box flexGrow={1} minHeight={0} gap={2} marginTop={1} overflow="hidden">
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
                  onPress={() => selectServer(leftTop + index)}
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
          flexGrow={1}
          minHeight={0}
          flexDirection="column"
          borderBackgroundColor={Color.BG}
          borderStyle="round"
          borderColor={Color.DISABLED_FG}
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
              {isNonEmptyString(selectedEntry.sourcePath) && (
                <Text color={Color.DISABLED_FG}>
                  {abbreviatePath(selectedEntry.sourcePath, getProjectRoot())}
                </Text>
              )}
              <Box
                ref={detailContainerRef}
                flexGrow={1}
                minHeight={0}
                flexDirection="column"
                overflow="hidden"
              >
                <ServerListView
                  entry={selectedEntry}
                  loading={loading}
                  top={detailTopClamped}
                  onScrollTopChange={setDetailTop}
                  containerRef={detailContainerRef}
                />
              </Box>
            </>
          )}
        </Box>
      </Box>

      <Box gap={2} flexShrink={0}>
        <Text color={Color.DISABLED_FG}>{'↑/↓ navigate • [ / ] detail'}</Text>
        <TextButton label="enter tools" onPress={openSelectedTools} />
        <TextButton label="esc close" onPress={closeView} />
      </Box>
    </McpScreenWrapper>
  );
}

interface ToolsViewProps {
  entry: McpServerEntry;
  loading: boolean;
  rows: number;
  columns: number;
  setView: (view: McpView) => void;
}

function McpToolOverviewScreen({
  entry,
  loading,
  rows,
  columns,
  setView,
}: ToolsViewProps): ReactNode {
  const containerRef = useRef<DOMElement>(null);

  const [toolIndex, setToolIndex] = useState<number>(0);
  const [scrollTop, setScrollTop] = useState<number>(0);

  const { tools } = entry;

  const { highlightedIndex, maxScroll, listRows } = useMemo(() => {
    const computedListRows = Math.max(1, rows - VIEW_CHROME_ROWS);
    return {
      highlightedIndex: Math.min(toolIndex, tools.length - 1),
      maxScroll: Math.max(0, tools.length - rows),
      listRows: computedListRows,
    };
  }, [rows, toolIndex, tools.length]);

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
        minHeight={0}
        flexDirection="column"
        marginY={1}
        overflow="hidden"
      >
        <ScrollList
          containerRef={containerRef}
          scrollTop={scrollTop}
          onScrollTopChange={setScrollTop}
        >
          <ToolDetailItems
            tools={tools}
            highlightedIndex={highlightedIndex}
            loading={loading}
          />
        </ScrollList>
      </Box>
      <Box flexDirection="row" flexShrink={0} gap={1}>
        <Text color={Color.DISABLED_FG}>↑/↓ scroll</Text>
        <DotSeparator shape="circle" />
        <TextButton
          label="esc back"
          onPress={() => setView(McpView.SERVER_LIST)}
        />
      </Box>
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
  if (loadingServers) {
    return <Text color={Color.DISABLED_FG}>Loading MCP servers…</Text>;
  }
  if (loadFailed) {
    return <Text color={Color.ERROR_FG}>MCP servers failed to load.</Text>;
  }
  return <Text color={Color.DISABLED_FG}>No MCP servers are configured.</Text>;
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
      <Box flexDirection="column" flexShrink={0}>
        <Text bold color={Color.FG}>
          {title}
        </Text>
        {isNonEmptyString(subtitle) && (
          <Text color={Color.DISABLED_FG}>{subtitle}</Text>
        )}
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
  onPress: () => void;
}

function McpServerRow({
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
        {emphasized ? '❯' : ' '}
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
}

function serverNameColor(disabled: boolean, emphasized: boolean): string {
  if (disabled) return Color.DISABLED_FG;
  return emphasized ? Color.PRIMARY_FG : Color.FG;
}

interface ToolDetailItemsProps {
  tools: McpTool[];
  highlightedIndex: number;
  loading: boolean;
}

function ToolDetailItems({
  tools,
  highlightedIndex,
  loading,
}: ToolDetailItemsProps): ReactNode {
  if (isNonEmptyArray(tools)) {
    return tools.map((tool, index) => (
      <ToolDetailItem
        key={tool.name}
        tool={tool}
        highlighted={index === highlightedIndex}
      />
    ));
  }

  if (loading) return <Text color={Color.DISABLED_FG}>Loading tools…</Text>;
  return <Text color={Color.DISABLED_FG}>This server exposes no tools.</Text>;
}

function ToolDetailItem({
  tool,
  highlighted,
}: {
  tool: McpTool;
  highlighted: boolean;
}): ReactNode {
  return (
    <Box flexDirection="column" paddingBottom={1}>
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

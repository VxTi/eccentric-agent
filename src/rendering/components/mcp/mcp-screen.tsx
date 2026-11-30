import { isNil, isNonEmptyArray, isNonEmptyString } from '@vxti/typed';
import { Box, Text, useInput, useWindowSize } from 'ink';
import { type ReactNode, useState } from 'react';
import { StatusFlag } from '../../../lib/agent/agent-base';
import type { McpTool } from '../../../lib/agent/mcp/mcp';
import { BACKGROUND_COLOR } from '../../../lib/constants';
import { useAppSelector } from '../../../lib/state';
import { ellipsize, Position } from '../../../lib/utils/string-utils';
import { useUi } from '../../context/ui-context';
import { useAgentStatusFlags } from '../../hooks';
import {
  type McpEntryStatus,
  type McpServerEntry,
  useMcpEntries,
} from './use-mcp-entries';

type McpView = 'servers' | 'tools';

const LEFT_PANE_PERCENT = 45;
const MARKER_WIDTH = 2;
const MIN_SUFFIX_WIDTH = 12;
const VIEW_CHROME_ROWS = 6;

export function McpScreen(): ReactNode {
  const { rows, columns } = useWindowSize();
  const { controller } = useAppSelector(state => state.app);
  const { closeUi } = useUi();
  const { entries, loading } = useMcpEntries();
  const flags = useAgentStatusFlags();

  const loadingServers = (flags & StatusFlag.LOADING_MCPS) !== 0;
  const loadFailed = (flags & StatusFlag.ERROR_LOADING_MCPS) !== 0;

  const [view, setView] = useState<McpView>('servers');
  const [selected, setSelected] = useState<number>(0);
  const [toolIndex, setToolIndex] = useState<number>(0);
  const [scrollTop, setScrollTop] = useState<number>(0);

  const selectedEntry = entries[selected];
  const tools = selectedEntry?.tools ?? [];
  const visibleCount = Math.max(1, rows - VIEW_CHROME_ROWS);
  const maxScroll = Math.max(0, tools.length - visibleCount);
  const leftPaneWidth = Math.floor((columns * LEFT_PANE_PERCENT) / 100);

  const stepServers = (step: 1 | -1): void => {
    if (!isNonEmptyArray(entries)) return;
    setSelected(index => (index + step + entries.length) % entries.length);
  };

  const stepTools = (step: 1 | -1): void => {
    if (!isNonEmptyArray(tools)) return;

    const next = Math.min(Math.max(0, toolIndex + step), tools.length - 1);
    setToolIndex(next);

    if (next < scrollTop) setScrollTop(Math.min(next, maxScroll));
    else if (next >= scrollTop + visibleCount)
      setScrollTop(Math.min(next - visibleCount + 1, maxScroll));
  };

  useInput((inputChar, key) => {
    // The chat input's Ctrl+C handling is inactive while this screen is open,
    // so the interrupt has to be raised here.
    if (key.ctrl && inputChar === 'c') {
      controller.abort();
      return;
    }

    if (key.escape) {
      if (view === 'tools') {
        setView('servers');
        setToolIndex(0);
        setScrollTop(0);
        return;
      }

      closeUi();
      return;
    }

    if (view === 'tools') {
      if (key.upArrow) stepTools(-1);
      else if (key.downArrow) stepTools(1);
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
      setView('tools');
      setToolIndex(0);
      setScrollTop(0);
    }
  });

  if (view === 'tools' && !isNil(selectedEntry)) {
    return (
      <Screen
        rows={rows}
        columns={columns}
        title={`MCP ${selectedEntry.name}`}
        subtitle="Tools exposed by this MCP server."
      >
        <Box flexGrow={1} flexDirection="column" marginTop={1}>
          {isNonEmptyArray(tools) ? (
            tools
              .slice(scrollTop, scrollTop + visibleCount)
              .map((tool, index) => (
                <ToolRow
                  key={tool.name}
                  tool={tool}
                  highlighted={scrollTop + index === toolIndex}
                />
              ))
          ) : loading ? (
            <Text color="gray">Loading tools…</Text>
          ) : (
            <Text color="gray">This server exposes no tools.</Text>
          )}
        </Box>
        <Text color="gray">{'↑/↓ scroll • esc back'}</Text>
      </Screen>
    );
  }

  return (
    <Screen
      rows={rows}
      columns={columns}
      title="MCP Servers"
      subtitle="Loaded, failed and disabled MCP servers. Select a server to inspect its tools."
    >
      <Box flexGrow={1} gap={2} marginTop={1}>
        <Box flexDirection="column" width={`${LEFT_PANE_PERCENT}%`}>
          {isNonEmptyArray(entries) ? (
            entries.map((entry, index) => (
              <ServerRow
                key={entry.name}
                entry={entry}
                highlighted={index === selected}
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
          flexGrow={1}
          flexDirection="column"
          borderStyle="round"
          borderColor="gray"
          paddingX={1}
        >
          {isNil(selectedEntry) ? (
            <EmptyServerList
              loadingServers={loadingServers}
              loadFailed={loadFailed}
            />
          ) : (
            <>
              <Text bold>{selectedEntry.name}</Text>
              <ServerDetail entry={selectedEntry} loading={loading} />
            </>
          )}
        </Box>
      </Box>
      <Text color="gray">{'↑/↓ navigate • enter tools • esc close'}</Text>
    </Screen>
  );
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

function Screen({
  rows,
  columns,
  title,
  subtitle,
  children,
}: ScreenProps): ReactNode {
  return (
    <Box
      flexDirection="column"
      height={rows}
      width={columns}
      paddingX={2}
      paddingTop={1}
      backgroundColor={BACKGROUND_COLOR}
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
}

function ServerDetail({ entry, loading }: ServerDetailProps): ReactNode {
  if (entry.status === 'failed') {
    return <Text color="red">{entry.failure}</Text>;
  }

  if (entry.status === 'disabled') {
    return <Text color="gray">This server is disabled in mcp.json.</Text>;
  }

  if (loading) return <Text color="gray">Loading tools…</Text>;

  if (!isNonEmptyArray(entry.tools)) {
    return <Text color="gray">This server exposes no tools.</Text>;
  }

  return (
    <>
      {entry.tools.map(tool => (
        <ToolRow key={tool.name} tool={tool} highlighted={false} />
      ))}
    </>
  );
}

interface ServerRowProps {
  entry: McpServerEntry;
  highlighted: boolean;
  width: number;
}

function ServerRow({ entry, highlighted, width }: ServerRowProps): ReactNode {
  const disabled = entry.status === 'disabled';
  const emphasized = highlighted && !disabled;

  return (
    <Box>
      <Text color={statusColor(entry.status)}>
        {statusMarker(entry.status)}
      </Text>
      <Text
        color={disabled ? 'gray' : emphasized ? 'red' : 'white'}
        underline={emphasized}
        italic={emphasized}
      >
        {` ${entry.name}`}
      </Text>
      <Text dimColor color="gray">
        {` ${statusSuffix(entry, width)}`}
      </Text>
    </Box>
  );
}

interface ToolRowProps {
  tool: McpTool;
  highlighted: boolean;
}

function ToolRow({ tool, highlighted }: ToolRowProps): ReactNode {
  return (
    <Box>
      <Text
        color={highlighted ? 'red' : 'white'}
        underline={highlighted}
        italic={highlighted}
      >
        <Text bold>{tool.name}</Text>
        <Text dimColor color="gray">
          {` — ${toolDescription(tool)}`}
        </Text>
      </Text>
    </Box>
  );
}

function statusMarker(status: McpEntryStatus): string {
  if (status === 'loaded') return '●';
  if (status === 'failed') return '✗';
  return '○';
}

function statusColor(status: McpEntryStatus): string {
  if (status === 'loaded') return 'green';
  if (status === 'failed') return 'red';
  return 'gray';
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

function toolDescription(tool: McpTool): string {
  if (!isNonEmptyString(tool.description)) return 'no description';
  return collapseWhitespace(tool.description);
}

function collapseWhitespace(value: string): string {
  return value.trim().replace(/\s+/g, ' ');
}

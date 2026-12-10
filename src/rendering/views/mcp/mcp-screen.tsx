import { isNil } from '@vxti/typed';
import { Box, Text, useWindowSize } from 'ink';
import { type ReactNode, useState } from 'react';
import { KeyCombination } from '../../../lib/constants';
import { exitApp } from '../../../lib/state';
import { Color } from '../../../lib/ui/colors';
import { useAppView } from '../../context/app-view-context';
import { useKeyPress } from '../../hooks';
import { TextButton } from '../../components/primitives/text-button';
import { McpScreenWrapper, McpView } from './mcp-screen-wrapper';
import {
  SCROLL_SIDEBAR_DOWN_CHAR,
  SCROLL_SIDEBAR_TOP_CHAR,
} from './server-detail-pane';
import { ServerList } from './server-list';
import { ServerToolListSidebar } from './server-tool-list-sidebar';
import { McpToolOverviewScreen } from './tool-overview-screen';
import { useMcpEntries } from './use-mcp-entries';

export function McpScreen(): ReactNode {
  const { rows, columns } = useWindowSize();
  const { entries, loading } = useMcpEntries();
  const { closeView } = useAppView();

  const [view, setView] = useState<McpView>(McpView.SERVER_LIST);
  const [selected, setSelected] = useState<number>(0);

  const selectedIndex = clampIndex(selected, entries.length);
  const selectedEntry = entries[selectedIndex];

  const openSelectedTools = (): void => {
    if (selectedEntry?.status === 'loaded') setView(McpView.TOOL_DETAILS);
  };

  const selectServer = (index: number): void => {
    if (index === selectedIndex) {
      openSelectedTools();
      return;
    }
    setSelected(index);
  };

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
      if (view === McpView.TOOL_DETAILS) setView(McpView.SERVER_LIST);
      else closeView();
      return;
    }

    if (view === McpView.TOOL_DETAILS) return;

    if (event.isKeyCombinationPressed(...KeyCombination.PICK_SELECTION)) {
      event.stopPropagating();
      openSelectedTools();
    }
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
        <ServerList
          entries={entries}
          selectedIndex={selectedIndex}
          onSelect={selectServer}
        />
        <ServerToolListSidebar
          selectedEntry={selectedEntry}
          loading={loading}
        />
      </Box>

      <Box gap={2} flexShrink={0}>
        <Text color={Color.DISABLED_FG}>
          {`↑/↓ navigate • ${SCROLL_SIDEBAR_TOP_CHAR} / ${SCROLL_SIDEBAR_DOWN_CHAR} detail`}
        </Text>
        <TextButton label="enter tools" onPress={openSelectedTools} />
        <TextButton label="esc close" onPress={closeView} />
      </Box>
    </McpScreenWrapper>
  );
}

function clampIndex(index: number, length: number): number {
  if (length === 0) return 0;
  return Math.min(Math.max(0, index), length - 1);
}

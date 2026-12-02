import { type ReactNode } from 'react';
import { StatusFlag } from '../../../lib/agent/agent-base';
import { useAgentStatus, useMinSize } from '../../hooks';
import type { McpServerEntry } from './use-mcp-entries';
import { isNil, type Nullable } from '@vxti/typed';
import { Box } from 'ink';
import { Color } from '../../../lib/ui/colors';
import { ServerDetailPane } from './server-detail-pane';
import { EmptyServerList } from './server-list';

const MIN_WINDOW_WIDTH_COLS = 80;

export function ServerToolListSidebar({
  selectedEntry,
  loading,
}: {
  selectedEntry: Nullable<McpServerEntry>;
  loading: boolean;
}) {
  const status = useAgentStatus();
  const { width: hasMinWidth } = useMinSize({ width: MIN_WINDOW_WIDTH_COLS });

  if (!hasMinWidth) return;

  const loadingServers = status.has(StatusFlag.LOADING_MCPS);
  const loadFailed = status.has(StatusFlag.ERROR_LOADING_MCPS);

  if (isNil(selectedEntry)) {
    return (
      <ScreenWrapper>
        <EmptyServerList
          loadingServers={loadingServers}
          loadFailed={loadFailed}
        />
      </ScreenWrapper>
    );
  }

  return (
    <ScreenWrapper>
      <ServerDetailPane
        key={selectedEntry.name}
        entry={selectedEntry}
        loading={loading}
      />
    </ScreenWrapper>
  );
}

function ScreenWrapper({ children }: { children: ReactNode }) {
  return (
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
      {children}
    </Box>
  );
}

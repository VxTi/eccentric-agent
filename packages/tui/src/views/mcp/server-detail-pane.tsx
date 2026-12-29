import type { McpServerEntry } from './use-mcp-entries';
import { isNonEmptyArray, isNonEmptyString } from '@vxti/typed';
import { Box, type DOMElement, Text, useWindowSize } from 'ink';
import { type ReactNode, type RefObject, useRef, useState } from 'react';
import { Color, abbreviatePath, getProjectRoot } from '@eccentric-agent/utils';
import { useKeyPress } from '../../hooks';
import { ScrollList } from '../../components/primitives/scroll-list';
import { VIEW_CHROME_ROWS } from './mcp-screen-wrapper';

const PANE_BORDER_ROWS = 2;

export const SCROLL_SIDEBAR_TOP_CHAR = '[';
export const SCROLL_SIDEBAR_DOWN_CHAR = ']';

export interface ServerDetailPaneProps {
  entry: McpServerEntry;
  loading: boolean;
}

export function ServerDetailPane({
  entry,
  loading,
}: ServerDetailPaneProps): ReactNode {
  const { rows } = useWindowSize();
  const containerRef = useRef<DOMElement>(null);
  const [detailTop, setDetailTop] = useState<number>(0);

  const detailHeaderRows = 2 + (isNonEmptyString(entry.sourcePath) ? 1 : 0);
  const detailRows = Math.max(
    1,
    Math.max(1, rows - VIEW_CHROME_ROWS) - PANE_BORDER_ROWS - detailHeaderRows
  );
  const maxDetailScroll = Math.max(0, entry.tools.length - detailRows);

  useKeyPress(event => {
    if (event.char === SCROLL_SIDEBAR_TOP_CHAR) {
      event.stopPropagating();
      setDetailTop(prev =>
        Math.min(Math.max(0, prev - detailRows), maxDetailScroll)
      );
      return;
    }

    if (event.char === SCROLL_SIDEBAR_DOWN_CHAR) {
      event.stopPropagating();
      setDetailTop(prev =>
        Math.min(Math.max(0, prev + detailRows), maxDetailScroll)
      );
    }
  });

  return (
    <>
      <Box flexWrap="wrap" gap={1} paddingBottom={1} flexShrink={0}>
        <Text bold>{entry.name}</Text>
        {isNonEmptyString(entry.sourcePath) && (
          <Text color={Color.DISABLED_FG}>
            {abbreviatePath(entry.sourcePath, getProjectRoot())}
          </Text>
        )}
      </Box>
      <Box
        ref={containerRef}
        flexGrow={1}
        minHeight={0}
        flexDirection="column"
        overflow="hidden"
      >
        <ServerListView
          entry={entry}
          loading={loading}
          top={Math.min(detailTop, maxDetailScroll)}
          onScrollTopChange={setDetailTop}
          containerRef={containerRef}
        />
      </Box>
    </>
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
    <ScrollList.Root
      containerRef={containerRef}
      scrollTop={top}
      onScrollTopChange={onScrollTopChange}
    >
      <ScrollList.Content>
        {entry.tools.map((tool, i) => (
          <Text color={Color.FG} bold key={`${tool.name}-${i}`}>
            {tool.name}
          </Text>
        ))}
      </ScrollList.Content>
    </ScrollList.Root>
  );
}

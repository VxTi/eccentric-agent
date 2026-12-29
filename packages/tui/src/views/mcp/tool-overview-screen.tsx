import type { McpTool } from '@eccentric-agent/core';
import type { McpServerEntry } from './use-mcp-entries';
import { isNonEmptyArray, isNonEmptyString } from '@vxti/typed';
import { Box, type DOMElement, Text } from 'ink';
import { type ReactNode, memo, useMemo, useRef, useState } from 'react';
import { Color } from '@eccentric-agent/utils';
import { useKeyPress } from '../../hooks';
import { ScrollList } from '../../components/primitives/scroll-list';
import { DotSeparator } from '../../components/primitives/separator';
import { TextButton } from '../../components/primitives/text-button';
import {
  McpScreenWrapper,
  McpView,
  VIEW_CHROME_ROWS,
} from './mcp-screen-wrapper';

export interface ToolOverviewScreenProps {
  entry: McpServerEntry;
  loading: boolean;
  rows: number;
  columns: number;
  setView: (view: McpView) => void;
}

export function McpToolOverviewScreen({
  entry,
  loading,
  rows,
  columns,
  setView,
}: ToolOverviewScreenProps): ReactNode {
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

  useKeyPress(event => {
    if (event.key.upArrow) {
      event.stopPropagating();
      stepTools(-1);
      return;
    }

    if (event.key.downArrow) {
      event.stopPropagating();
      stepTools(1);
    }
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
        <ScrollList.Root
          containerRef={containerRef}
          scrollTop={scrollTop}
          onScrollTopChange={setScrollTop}
        >
          <ScrollList.Content>
            <ToolDetailItems
              tools={tools}
              highlightedIndex={highlightedIndex}
              loading={loading}
            />
          </ScrollList.Content>
        </ScrollList.Root>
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

const ToolDetailItem = memo(function ToolDetailItem({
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
});

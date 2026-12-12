import { Box, Newline, Text, useWindowSize } from 'ink';
import { Fragment, useMemo } from 'react';
import {
  makeRenderableMessageParts,
  type RenderableMessageBlock,
} from '../../terminal-markdown-renderer/markdown-renderer';
import type { MessagePart } from '../../../lib/types/messages';
import { CollapsibleDiff } from './collapsible-diff';

// Columns the parsed markdown may assume: MessageList horizontal padding (2)
// plus the marker column every message row reserves for its bullet/prefix (2).
// Diff grids are laid out against this width, so under-reserving would make
// their rows overflow and re-wrap mid-cell.
const PARSE_WIDTH_RESERVE = 4;

interface MarkdownViewProps {
  content: string;
  parts?: MessagePart[];
  uid: string;
}

export function ChatMessageContent({ content, parts, uid }: MarkdownViewProps) {
  const { columns } = useWindowSize();
  const width = columns - PARSE_WIDTH_RESERVE;
  const blocks = useMemo(
    () => makeRenderableMessageParts(content, parts, width),
    [content, parts, width]
  );

  // Render as a column of one <Text> per line. Each <Text> is its own row, so
  // lines are single-spaced. A trailing '\n' inside a <Text> here (especially
  // within the parent's wrapping row layout) produces extra blank lines, which
  // is what made tables and multi-line content double-space.
  return (
    <Box flexDirection="column" flexShrink={1}>
      {blocks.map((block, index) => (
        <Fragment key={`${uid}-${index}`}>
          {index > 0 && <Newline />}
          <RenderableBlock
            block={block}
            uid={`${uid}-${index}`}
            width={width}
          />
        </Fragment>
      ))}
    </Box>
  );
}

function RenderableBlock({
  block,
  uid,
  width,
}: {
  block: RenderableMessageBlock;
  uid: string;
  width: number;
}) {
  if (block.kind === 'diff')
    return <CollapsibleDiff part={block.part} width={width} key={uid} />;

  return block.lines.map((line, lineIndex) => (
    <Text key={`${uid}-${lineIndex}`} wrap="wrap">
      {line}
    </Text>
  ));
}

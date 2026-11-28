import type { DiffMessagePart } from '../../../lib/types/messages';
import { isNotNil } from '@vxti/typed';
import { Box, Text } from 'ink';
import { useMemo, useState } from 'react';
import { Button } from '../button';
import { diffLines } from '../../terminal-markdown-renderer/markdown-renderer';

/** Diff rows shown before the hidden tail is collapsed into a hint. */
const COLLAPSED_DIFF_MAX_LINES = 8;

interface CollapsibleDiffProps {
  part: DiffMessagePart;
  width: number;
}

export interface CollapsedDiffLines {
  visible: string[];
  hiddenCount: number;
}

export function collapseDiffLines(
  lines: string[],
  max: number
): CollapsedDiffLines {
  if (lines.length <= max) return { visible: lines, hiddenCount: 0 };
  return { visible: lines.slice(0, max), hiddenCount: lines.length - max };
}

export function CollapsibleDiff({ part, width }: CollapsibleDiffProps) {
  const [isExpanded, setIsExpanded] = useState(false);

  const { visible, hiddenCount } = useMemo(() => {
    const visible = diffLines(part, width);
    if (isExpanded) return { visible, hiddenCount: 0 };

    return collapseDiffLines(visible, COLLAPSED_DIFF_MAX_LINES);
  }, [isExpanded, part, width]);
  const footer = diffFooter(isExpanded, hiddenCount);

  return (
    <Box flexDirection="column" flexShrink={1}>
      {visible.map((line, index) => (
        <Text key={index} wrap="wrap">
          {line}
        </Text>
      ))}
      {isNotNil(footer) && (
        <Button
          label={footer}
          onPress={() => setIsExpanded(expanded => !expanded)}
        />
      )}
    </Box>
  );
}

function diffFooter(
  isExpanded: boolean,
  hiddenCount: number
): string | undefined {
  if (isExpanded) return '(click to collapse)';
  if (hiddenCount === 0) return undefined;
  return `… ${hiddenCount} more lines (click to expand)`;
}

import { isNil } from '@vxti/typed';
import type { DiffMessagePart } from '../../../lib/types/messages';
import { Box, Text } from 'ink';
import { type Dispatch, type SetStateAction, useMemo, useState } from 'react';
import { Color } from '../../../lib/ui/colors';
import { Button } from '../../components/primitives/button';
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
  const lines = useMemo(() => diffLines(part, width), [part, width]);

  const { visible, hiddenCount } = isExpanded
    ? { visible: lines, hiddenCount: 0 }
    : collapseDiffLines(lines, COLLAPSED_DIFF_MAX_LINES);

  return (
    <Box flexDirection="column" flexShrink={1}>
      {visible.map((line, index) => (
        <Text key={index} wrap="wrap">
          {line}
        </Text>
      ))}
      <FooterButton
        hiddenCount={hiddenCount}
        expanded={isExpanded}
        setExpanded={setIsExpanded}
      />
    </Box>
  );
}

function FooterButton({
  hiddenCount,
  expanded,
  setExpanded,
}: {
  hiddenCount: number;
  expanded: boolean;
  setExpanded: Dispatch<SetStateAction<boolean>>;
}) {
  const [hovering, setHovering] = useState(false);
  const footer = diffFooter(expanded, hiddenCount);
  if (isNil(footer)) return;

  return (
    <Button
      onPointerEnter={() => setHovering(true)}
      onPointerLeave={() => setHovering(false)}
      onMousePress={() => setExpanded(prev => !prev)}
    >
      <Text wrap="wrap" dimColor={hovering} color={Color.DISABLED_FG}>
        {footer}
      </Text>
    </Button>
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

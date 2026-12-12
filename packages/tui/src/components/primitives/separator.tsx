import { Text } from 'ink';
import { Color } from '@eccentric-agent/common';

interface DotSeparatorProps {
  shape?: 'square' | 'circle';
}

export function DotSeparator({ shape = 'square' }: DotSeparatorProps) {
  const char = shape === 'square' ? '▪' : '•';
  return <Text color={Color.DISABLED_FG}>{char}</Text>;
}

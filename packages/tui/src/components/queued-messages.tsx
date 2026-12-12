import type { ReactNode } from 'react';
import { Text } from 'ink';
import { Color } from '@eccentric-agent/common';
import { useAgent } from '../hooks';

export function QueuedMessages(): ReactNode {
  const { queuedMessageCount } = useAgent();
  if (queuedMessageCount === 0) return;

  const label = `${queuedMessageCount} message${queuedMessageCount === 1 ? '' : 's'} queued`;

  return (
    <Text color={Color.DANGER_FG} italic>
      {label}
    </Text>
  );
}

import { isNil } from '@vxti/typed';
import { Box, Text } from 'ink';
import { useCallback, useState, useSyncExternalStore } from 'react';
import { StatusFlag, ReasoningEffort } from '../../lib/agent/agent-base';
import { useKeyPress } from '../context/user-input-context';
import { useAgent, useGitInfo } from '../hooks';
import { QueuedMessages } from './queued-messages';
import { ReasoningIndicator } from './reasoning-indicator';
import { ellipsize, Position } from '../../lib/utils/string-utils';

const reasoningEffortChars = ['○', '◔', '◑', '◕', '●'];

const errorFlagLabels = new Map<StatusFlag, string>([
  [StatusFlag.COMPACTING_CONTEXT_FAILED, 'context compaction failed'],
  [StatusFlag.ERROR_LOADING_SKILLS, 'skill loading failed'],
  [StatusFlag.ERROR_LOADING_MCPS, 'mcp loading failed'],
  [StatusFlag.ERROR_LOADING_MEMORIES, 'memory loading failed'],
  [StatusFlag.ERROR_STREAMING, 'streaming failed'],
]);

function StatusFlags() {
  const flags = useAgentStatusFlags();
  const [expanded, setExpanded] = useState(false);

  useKeyPress(event => {
    if (!event.key.ctrl || event.char !== 'e') return;

    event.stopPropagation();
    setExpanded(prev => !prev);
  });

  const activeErrors = [...errorFlagLabels].filter(
    ([flag]) => (flags & flag) !== 0
  );
  if (activeErrors.length === 0) return;

  if (!expanded) {
    return (
      <Text color="red">
        ⚠ {activeErrors.length} error{activeErrors.length > 1 ? 's' : ''} —
        ctrl+e
      </Text>
    );
  }

  return (
    <Box gap={2}>
      {activeErrors.map(([flag, label]) => (
        <Text key={flag} color="red" bold>
          ✗ {label}
        </Text>
      ))}
    </Box>
  );
}

function useAgentStatusFlags(): StatusFlag {
  const { agent } = useAgent();
  const subscribe = useCallback(
    (onChange: () => void) => agent.status.onFlagChange(onChange),
    [agent]
  );

  return useSyncExternalStore(subscribe, () => agent.status.flags);
}

export function TopInfoBar() {
  const {
    reasoningEffort,
    agent: { model },
  } = useAgent();

  return (
    <Box
      alignSelf="flex-start"
      justifyContent="space-between"
      width="100%"
      paddingX={2}
    >
      <Box gap={2}>
        <QueuedMessages />
        <StatusFlags />
        <GitInfo />
        <ReasoningIndicator />
      </Box>
      <Box gap={1}>
        <Text color="blueBright" bold>
          {model.label}
        </Text>
        <Text dimColor color="gray">
          •
        </Text>
        <Text color="gray">
          {reasoningEffortChars[getReasoningEffortIdx(reasoningEffort)]}{' '}
          {reasoningEffort}
        </Text>
      </Box>
    </Box>
  );
}

function GitInfo() {
  const { gitInfo, loading } = useGitInfo();

  if (loading || isNil(gitInfo)) return;

  const { currentBranch, repoName } = gitInfo;
  if (isNil(currentBranch) || isNil(repoName)) return;

  return (
    <Box gap={1}>
      <Text color="gray">{repoName}</Text>
      <Text dimColor color="gray">
        •
      </Text>
      <Text>{ellipsize(currentBranch, 50, Position.END)}</Text>
    </Box>
  );
}

function getReasoningEffortIdx(reasoningEffort: ReasoningEffort) {
  switch (reasoningEffort) {
    case ReasoningEffort.NONE:
      return 0;
    case ReasoningEffort.MINIMAL:
      return 1;
    case ReasoningEffort.LOW:
      return 1;
    case ReasoningEffort.MEDIUM:
      return 2;
    case ReasoningEffort.HIGH:
      return 3;
    case ReasoningEffort.EXTRA_HIGH:
      return 3;
    case ReasoningEffort.MAX:
      return 4;
  }
}

import { isNil } from '@vxti/typed';
import { Box, Text } from 'ink';
import { useState } from 'react';
import { StatusFlag, ReasoningEffort } from '@eccentric-agent/core';
import { KeyCombination } from '../constants';
import { openEffortMenu, openModelMenu } from '../input/suggestions';
import { Color, ellipsize, Position } from '@eccentric-agent/utils';
import {
  useAgent,
  useAgentStatus,
  useGitInfo,
  useKeyPress,
  useMinSize,
} from '../hooks';
import { TextButton } from './primitives/text-button';
import { DotSeparator } from './primitives/separator';
import { QueuedMessages } from './queued-messages';
import { ReasoningIndicator } from './reasoning-indicator';

const reasoningEffortChars = ['○', '◔', '◑', '◕', '●'];

const errorFlagLabels = new Map<StatusFlag, string>([
  [StatusFlag.COMPACTING_CONTEXT_FAILED, 'context compaction failed'],
  [StatusFlag.ERROR_LOADING_SKILLS, 'skill loading failed'],
  [StatusFlag.ERROR_LOADING_MCPS, 'mcp loading failed'],
  [StatusFlag.ERROR_LOADING_MEMORIES, 'memory loading failed'],
  [StatusFlag.ERROR_STREAMING, 'streaming failed'],
]);

function StatusFlags() {
  const status = useAgentStatus();
  const [expanded, setExpanded] = useState(false);

  useKeyPress(event => {
    if (event.isKeyCombinationPressed(KeyCombination.TOGGLE_ERRORS)) {
      event.stopPropagating();
      setExpanded(prev => !prev);
    }
  });

  const activeErrors = [...errorFlagLabels].filter(([flag]) =>
    status.has(flag)
  );
  if (activeErrors.length === 0) return;

  if (!expanded) {
    return (
      <Text color={Color.ERROR_FG}>
        ⚠ {activeErrors.length} error{activeErrors.length > 1 ? 's' : ''} —
        {KeyCombination.TOGGLE_ERRORS}
      </Text>
    );
  }

  return (
    <Box gap={2}>
      {activeErrors.map(([flag, label]) => (
        <Text key={flag} color={Color.ERROR_FG} bold>
          ✗ {label}
        </Text>
      ))}
    </Box>
  );
}

export function TopInfoBar() {
  const { reasoningEffort, agent, instance } = useAgent();

  return (
    <Box
      alignSelf="flex-start"
      justifyContent="space-between"
      width="100%"
      paddingX={2}
      paddingTop={1}
    >
      <Box gap={2}>
        <QueuedMessages />
        <StatusFlags />
        <GitInfo />
        <ReasoningIndicator />
      </Box>
      <Box gap={1}>
        <TextButton
          label={agent.model.label}
          onPress={() => openModelMenu(instance)}
        >
          <Text color={Color.PRIMARY_FG} bold>
            {agent.model.label}
          </Text>
        </TextButton>
        <DotSeparator shape="circle" />
        <TextButton
          label={reasoningEffort}
          onPress={() => openEffortMenu(instance)}
        >
          <Text color={Color.DISABLED_FG}>
            {reasoningEffortChars[getReasoningEffortIdx(reasoningEffort)]}{' '}
            {reasoningEffort}
          </Text>
        </TextButton>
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
      <ProjectName repoName={repoName} />
      <DotSeparator shape="circle" />
      <Text>{ellipsize(currentBranch, 50, Position.END)}</Text>
    </Box>
  );
}

function ProjectName({ repoName }: { repoName: string }) {
  const { width: fitsFullWidth } = useMinSize({ width: 80 });

  const text = fitsFullWidth
    ? repoName
    : ellipsize(repoName, 24, Position.MIDDLE);

  return <Text color={Color.DISABLED_FG}>{text}</Text>;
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

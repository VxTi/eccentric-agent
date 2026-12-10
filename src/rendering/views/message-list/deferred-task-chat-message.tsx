import type { BaseProps } from './common';
import { entries, isNonEmptyString } from '@vxti/typed';
import {
  type DeferredTask,
  type DeferredTaskMessage,
  DeferredTaskStatus,
} from '../../../lib/types/messages';
import { Color } from '../../../lib/ui/colors';
import { ShimmerText } from '../../components/primitives/shimmer-text';
import { Spinner } from '../../components/primitives/spinner';
import { Box, Text } from 'ink';

const ACTIVITY_SHIMMER_INTERVAL_MS = 180;
const ACTIVITY_BRIGHTNESS = { min: 80, max: 200 };

export function DeferredTaskChatMessage({
  message,
}: BaseProps<DeferredTaskMessage>) {
  return (
    <Box flexShrink={0}>
      <Box flexDirection="column" flexShrink={1}>
        {entries(message.deferredTasks).map(([name, task]) => (
          <DeferredTaskRow key={name} name={name} task={task} />
        ))}
      </Box>
    </Box>
  );
}

const ACTIVITY_MAX_LENGTH = 60;

/** The row's activity summary: the task's latest reported activity when it
 *  has one, otherwise a label derived from its status. Truncated so a verbose
 *  report still renders as a single short line. */
function getDeferredActivity(task: DeferredTask): string {
  const activity = isNonEmptyString(task.report, true)
    ? task.report
    : getDeferredStatusLabel(task);
  return activity.length <= ACTIVITY_MAX_LENGTH
    ? activity
    : `${activity.slice(0, ACTIVITY_MAX_LENGTH - 1)}…`;
}

function getDeferredStatusLabel(task: DeferredTask): string {
  switch (task.status) {
    case DeferredTaskStatus.PENDING:
      return 'Pending';
    case DeferredTaskStatus.RUNNING:
      return 'Running';
    case DeferredTaskStatus.SUCCEEDED:
      return 'Done';
    case DeferredTaskStatus.FAILED:
      return 'Failed';
  }
}

function DeferredTaskRow({ name, task }: { name: string; task: DeferredTask }) {
  const activity = `— ${getDeferredActivity(task)}`;

  return (
    <Box flexDirection="row" gap={1} flexShrink={0}>
      <TaskGlyph status={task.status} />
      <Text>{name}</Text>
      <Box flexShrink={1}>
        <StatusMessage task={task} activity={activity} />
      </Box>
    </Box>
  );
}

function StatusMessage({
  task,
  activity,
}: {
  task: DeferredTask;
  activity: string;
}) {
  if (task.status !== DeferredTaskStatus.RUNNING) {
    return <Text dimColor>{activity}</Text>;
  }

  return (
    <ShimmerText
      text={activity}
      interval={ACTIVITY_SHIMMER_INTERVAL_MS}
      brightness={ACTIVITY_BRIGHTNESS}
    />
  );
}

function TaskGlyph({ status }: { status: DeferredTaskStatus }) {
  switch (status) {
    case DeferredTaskStatus.PENDING:
      return <Text dimColor>○</Text>;
    case DeferredTaskStatus.RUNNING:
      return <Spinner />;
    case DeferredTaskStatus.SUCCEEDED:
      return <Text color={Color.SUCCESS_FG}>✓</Text>;
    case DeferredTaskStatus.FAILED:
      return <Text color={Color.ERROR_FG}>✖</Text>;
  }
}

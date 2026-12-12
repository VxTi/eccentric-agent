import type { NotifierChannel } from '../../../events/notifier';
import type { ToolChannelParams } from '../../tool-definition';
import chalk from 'chalk';
import { beforeEach, describe, expect, it } from 'vitest';
import { createAgent } from '../../../__testutils__/agent-fixtures';
import { TaskStatus, type Task, type TaskUpdate } from '../../../tasks';
import { updateTaskList } from './update-task-list';

const channel = {
  notify: () => {},
  addInterceptor: () => {},
} as unknown as NotifierChannel<ToolChannelParams>;

const agent = createAgent('/virtual/cwd');

function taskOf(index: number, status: TaskStatus): Task {
  return {
    id: `${index + 1}`,
    description: `task ${index + 1}`,
    status,
  };
}

function renderProgress(
  statuses: TaskStatus[],
  updates: TaskUpdate[]
): Promise<string> {
  agent.taskList.set(statuses.map((status, i) => taskOf(i, status)));
  return Promise.resolve(
    updateTaskList.handle({
      input: { updates },
      channel,
      signal: new AbortController().signal,
      agent,
    })
  ).then(result => {
    if (!result.ok) throw new Error('expected a successful handle result');

    return updateTaskList.outputToString({
      output: result.data.data,
      channel,
      context: {},
      agent,
    });
  });
}

beforeEach(() => {
  agent.taskList.clear();
  // The test env has no TTY, so chalk would strip the color and the snapshot
  // could not pin the progressed bar's rendering.
  chalk.level = 3;
});

describe('update_task_list progress bar', () => {
  it('fails when no task list exists', async () => {
    const result = await updateTaskList.handle({
      input: { updates: [{ id: '1', status: TaskStatus.COMPLETED }] },
      channel,
      signal: new AbortController().signal,
      agent,
    });

    expect(result.ok).toBe(false);
  });

  it('renders an empty bar for a freshly started list', async () => {
    const statuses = [
      TaskStatus.PENDING,
      TaskStatus.PENDING,
      TaskStatus.PENDING,
    ];
    expect(
      await renderProgress(statuses, [
        { id: '1', status: TaskStatus.IN_PROGRESS },
      ])
    ).toMatchSnapshot();
  });

  it('renders a partially filled bar mid progress', async () => {
    const statuses = [
      TaskStatus.PENDING,
      TaskStatus.PENDING,
      TaskStatus.PENDING,
    ];
    expect(
      await renderProgress(statuses, [
        { id: '1', status: TaskStatus.COMPLETED },
      ])
    ).toMatchSnapshot();
  });

  it('renders a full bar when every task is completed', async () => {
    const statuses = [
      TaskStatus.PENDING,
      TaskStatus.PENDING,
      TaskStatus.PENDING,
    ];
    expect(
      await renderProgress(statuses, [
        { id: '1', status: TaskStatus.COMPLETED },
        { id: '2', status: TaskStatus.COMPLETED },
        { id: '3', status: TaskStatus.COMPLETED },
      ])
    ).toMatchSnapshot();
  });

  it('renders a full-width bar for a single completed task', async () => {
    expect(
      await renderProgress(
        [TaskStatus.PENDING],
        [{ id: '1', status: TaskStatus.COMPLETED }]
      )
    ).toMatchSnapshot();
  });
});

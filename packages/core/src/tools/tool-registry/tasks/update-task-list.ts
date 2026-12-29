import * as z from 'zod';
import chalk from 'chalk';
import { Result, Color } from '@eccentric-agent/utils';
import { describeTaskProgress, type Task, TaskStatus } from '../../../tasks';
import { createTool } from '../../tool-definition';

export const updateTaskList = createTool({
  internalName: 'update_task_list',
  acpKind: 'other',
  name: 'Update Task List',
  description:
    'Updates the status of one or more tasks in the current task list. Pass an array of updates, each' +
    ` referencing a task by its \`id\` and giving the new \`status\` ("${TaskStatus.PENDING}", "${TaskStatus.IN_PROGRESS}", or` +
    ` "${TaskStatus.COMPLETED}"). Mark a task "${TaskStatus.IN_PROGRESS}" right before you start working on it and "${TaskStatus.COMPLETED}"` +
    ' immediately after it is finished — do not batch completions at the end. Fails if no task list' +
    ' has been created yet or if an `id` does not match any existing task.',

  get inputSchema() {
    return inputSchema;
  },
  get outputSchema() {
    return outputSchema;
  },

  handle({
    input: { updates },
    toolContext: {
      agent: { taskList },
    },
  }) {
    if (!taskList.hasTasks) {
      return Result.Error(
        'No task list exists. Call `create_task_list` before updating tasks.'
      );
    }

    const tasks: Task[] = taskList.updateTasks(updates);

    return Result.Ok({
      data: { tasks, progress: describeTaskProgress(tasks) },
    });
  },

  inputToString({ input: { updates } }) {
    const lines = updates
      .map(({ id, status }) => `  - [${id}] → ${statusNameMapping[status]}`)
      .join('\n');
    return `Update task list:\n${lines}`;
  },

  outputToString({ output: { tasks } }) {
    const total = tasks.length;
    const completed = countCompleted(tasks);
    return `Task progress: [${progressBar(completed, total)}] ${completed} / ${total}`;
  },
});

// Mirrors the progress bar of `aws cdk` commands (see `printBar` in the CDK
// CLI): full blocks, an eighth-block for the fractional slot, middle dots as
// filler and a percentage suffix.
const PROGRESS_BAR_WIDTH = 30;
const PARTIAL_BLOCKS = ['', '▏', '▎', '▍', '▌', '▋', '▊', '▉'];

function countCompleted(tasks: Task[]): number {
  return tasks.filter(t => t.status === TaskStatus.COMPLETED).length;
}

function progressBar(completed: number, total: number): string {
  const fraction = Math.min(completed / total, 1);
  const innerWidth = PROGRESS_BAR_WIDTH - 2;
  const chars = innerWidth * fraction;
  const full = '█'.repeat(Math.floor(chars));
  const partial =
    PARTIAL_BLOCKS[
      Math.floor((chars - Math.floor(chars)) * PARTIAL_BLOCKS.length)
    ] ?? '';
  const filler = '·'.repeat(
    innerWidth - Math.floor(chars) - (partial !== '' ? 1 : 0)
  );
  const progressed = chalk.hex(Color.PRIMARY_FG)(full + partial);
  return `${progressed}${filler}`;
}

const statusNameMapping: Record<TaskStatus, string> = {
  [TaskStatus.PENDING]: 'Pending',
  [TaskStatus.IN_PROGRESS]: 'In Progress',
  [TaskStatus.COMPLETED]: 'Completed',
};

const TaskStatusUpdateSchema = z.object({
  id: z
    .string()
    .describe('The `id` of the task to update, as set in `create_task_list`.'),
  status: z
    .enum(TaskStatus)
    .describe('The new status for the referenced task.'),
});

const TaskStatusSchema = z.object({
  id: z.string(),
  description: z.string(),
  status: z.enum(TaskStatus),
});

const inputSchema = z.object({
  updates: z
    .array(TaskStatusUpdateSchema)
    .min(1)
    .describe('The set of task status updates to apply.'),
});

const outputSchema = z.object({
  tasks: z.array(TaskStatusSchema),
  progress: z.string(),
});

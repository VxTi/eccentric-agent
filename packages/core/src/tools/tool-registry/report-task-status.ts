import * as z from 'zod';
import { isNil } from '@vxti/typed';
import { Result } from '@eccentric-agent/utils';
import { createTool } from '../tool-definition';

export const reportTaskStatus = createTool({
  internalName: 'report_task_status',
  acpKind: 'other',
  name: 'Report Task Status',
  description:
    'Call this whenever your focus shifts to report what you are currently' +
    ' working on — a short, present-tense status such as `reading files` or' +
    ' `running the test suite`. The delegating task list shows it next to' +
    ' your task so the user can follow the live progress of delegated work.' +
    ' Your task displays as Pending until its dependencies finish, so report' +
    ' early and often. Do NOT use it to signal completion — finishing is' +
    ' signalled by `complete_goal`.',

  get inputSchema() {
    return inputSchema;
  },
  get outputSchema() {
    return outputSchema;
  },

  handle({ input, toolContext: { agent } }) {
    const { onStatusReport } = agent;
    if (isNil(onStatusReport)) {
      return Result.Error(
        '`report_task_status` is only available to delegated task agents.'
      );
    }
    onStatusReport(input.status);

    return Result.Ok({ data: { ok: true } });
  },

  inputToString: ({ input: { status } }) => `Reporting status: ${status}`,
  outputToString: () => 'Status reported',
});

const inputSchema = z.object({
  status: z
    .string()
    .describe('Short, present-tense summary of what you are currently doing.'),
});
const outputSchema = z.object({
  ok: z.boolean(),
});

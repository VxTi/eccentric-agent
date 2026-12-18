import type { CaptureTarget } from '../../screen-capture/screen-capturer';
import { isNotNil } from '@vxti/typed';
import chalk from 'chalk';
import * as z from 'zod';
import { Result } from '@eccentric-agent/utils';
import { captureScreen } from '../../screen-capture/capturer';

import { Modality } from '../../models/types';
import { createTool, ToolSelectionOption } from '../tool-definition';

const PNG_MIME_TYPE = 'image/png';

export const screenCapture = createTool({
  internalName: 'screen_capture',
  acpKind: 'read',
  name: 'Screen capture',
  description:
    'Captures a screenshot and returns it as a PNG image attached to the' +
    ' conversation. Without arguments it captures the entire screen; with the' +
    ' optional `pid`, it targets a visible window of that process — the pid' +
    ' is a process id as reported by the OS (e.g. obtained via `shell` or' +
    ' `ps`), and only a visible, on-screen window of that process is' +
    ' captured; with the optional `processName`, it targets a visible window' +
    ' of the process with that name (case-insensitive). If the target cannot' +
    ' be resolved to a visible window, or capturing that window fails, the' +
    ' tool falls back to capturing the entire screen and reports this in its' +
    ' output note. Note: on macOS, Screen Recording permission may be' +
    ' required for this to succeed (and similar screen-capture permissions' +
    ' may apply on other platforms).',

  get inputSchema() {
    return inputSchema;
  },
  get outputSchema() {
    return outputSchema;
  },

  requiresModality: [Modality.IMAGE],

  requiresApproval: () => true,

  approvalOptions({ input: { pid, processName } }) {
    return {
      title:
        chalk.yellow('△') + chalk.whiteBright(' Screen capture permission'),
      description: describeApproval(pid, processName),
      options: [
        { option: ToolSelectionOption.ALLOW, text: 'Approve' },
        { option: ToolSelectionOption.DENY, text: 'Deny' },
      ],
    };
  },

  async handle({ input: { pid, processName } }) {
    const result = await captureScreen(toCaptureTarget(pid, processName));

    if (!result.ok) return Result.Error(result.error);

    return Result.Ok({
      data: result.data.outcome,
      artifacts: [
        {
          type: 'image',
          mimeType: PNG_MIME_TYPE,
          data: result.data.image.toString('base64'),
        },
      ],
    });
  },

  inputToString({ input: { pid, processName } }) {
    return `Capturing ${captureTarget(pid, processName)}`;
  },

  outputToString({ output: { mode, pid, processName, note } }) {
    const target =
      mode === 'window'
        ? describeWindowTarget(pid, processName)
        : 'the entire screen';
    const noteSuffix = isNotNil(note) ? ` (${note})` : '';

    return `Captured ${target}${noteSuffix}; the screenshot is attached to the conversation.`;
  },
});

function describeApproval(
  pid: number | undefined,
  processName: string | undefined
): string {
  return (
    `The agent wants to capture ${captureTarget(pid, processName)}, ` +
    'falling back to the entire screen if it has no visible window.' +
    ' Screen Recording permission may be required on macOS.'
  );
}

function captureTarget(
  pid: number | undefined,
  processName: string | undefined
): string {
  if (isNotNil(pid)) return `a visible window of process \`${pid}\``;
  if (isNotNil(processName))
    return `a visible window of process \`${processName}\``;
  return 'the entire screen';
}

function toCaptureTarget(
  pid: number | undefined,
  processName: string | undefined
): CaptureTarget {
  if (isNotNil(pid)) return { kind: 'pid', pid };
  if (isNotNil(processName)) return { kind: 'name', name: processName };
  return { kind: 'screen' };
}

function describeWindowTarget(
  pid: number | undefined,
  processName: string | undefined
): string {
  if (isNotNil(pid)) return `the window of process ${pid}`;
  return `the window of process '${processName}'`;
}

const inputSchema = z.object({
  pid: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      'Optional process id. When given, a visible window owned by that process' +
        ' is captured, falling back to the whole screen if the process has no' +
        ' visible window.'
    ),
  processName: z
    .string()
    .min(1)
    .optional()
    .describe(
      'Optional process name. When given, a visible window of the process' +
        ' with that name is captured (case-insensitive), falling back to the' +
        ' whole screen if no such window is found.'
    ),
});

const outputSchema = z.object({
  mode: z
    .enum(['window', 'screen'])
    .describe(
      'Which capture path was taken: a process window or the whole screen.'
    ),
  pid: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('The process id whose window was requested, when one was given.'),
  processName: z
    .string()
    .optional()
    .describe(
      'The process name whose window was requested, when one was given.'
    ),
  note: z
    .string()
    .optional()
    .describe(
      'Explains a fallback (e.g. the pid had no visible window so the entire' +
        ' screen was captured instead) or platform/tooling details.'
    ),
});

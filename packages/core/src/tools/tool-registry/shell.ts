import { isNonEmptyArray, isNonEmptyString, isNotNil } from '@vxti/typed';
import chalk from 'chalk';
import { exec } from 'child_process';
import * as z from 'zod';
import {
  Result,
  ellipsize,
  Position,
  TimeFormat,
  TimeScale,
} from '@eccentric-agent/utils';
import { ConfigKey } from '../../agent-base';
import { decide, DECISION_MODEL_ID } from '../../inference';
import { createTool, ToolSelectionOption } from '../tool-definition';

export const shell = createTool({
  internalName: 'shell',
  acpKind: 'execute',
  name: 'Shell',
  description:
    'Executes a command and returns its stdout, stderr, and exit code. For' +
    ' terminal operations like git, npm, builds, and tests — NOT for file work:' +
    ' read files with `read_file` (not cat/head/tail), search with `grep` (not' +
    ' grep/rg), locate files with `find_file` (not find/ls), edit with' +
    ' `replace_in_file` (not sed/awk), create with `create_file` (not echo' +
    ' redirection). Reach for the dedicated tools first; use this tool only when' +
    ' no other tool fits, or when the user makes the request to do so.' +
    ' Use it optimally: chain dependent commands into one call with `&&` (stop on' +
    ' failure) or `;` (always continue) — e.g. `npm run build && npm test` —' +
    ' instead of one call per command, and issue independent commands as parallel' +
    ' calls in the same step. Pass a `cwd` rather than prefixing `cd`.' +
    ' Check `--help`, the package manifest, or a web search for non-obvious' +
    ' command syntax or versions rather than guessing flags.' +
    ' Commands the user has not trusted yet are safety-checked and may require' +
    ' approval.',

  get inputSchema() {
    return inputSchema;
  },
  get outputSchema() {
    return outputSchema;
  },

  async handle({
    input: { command, timeoutMs, cwd, description },
    toolContext: { channel },
  }) {
    const { stdout, stderr, exitCode } = await new Promise<{
      stdout: string;
      stderr: string;
      exitCode: number;
    }>(resolve => {
      const process = exec(
        command,
        {
          cwd,
          timeout: timeoutMs ?? DEFAULT_TIMEOUT_MS,
          maxBuffer: MAX_BUFFER_10_MB,
        },
        (error, stdout, stderr) => {
          const totalErr = error ? [stderr, error.message].join('\n') : stderr;

          resolve({
            stdout,
            stderr: totalErr,
            exitCode: isNotNil(error?.code)
              ? Number.parseInt(String(error.code), 10)
              : 0,
          });
        }
      );
      process.on('message', msg => {
        channel.notify({ content: JSON.stringify(msg) });
      });
    });

    return Result.Ok({
      data: { stdout, stderr, exitCode },
      context: { command, description },
    });
  },

  async requiresApproval({ input: { command }, toolContext: { agent } }) {
    if (isAllowedCommand(command)) return false;

    if (!agent.getConfigValue(ConfigKey.AUTO_APPROVE, false)) return true;

    const safe = await isCommandSafe(command);
    return !safe;
  },

  onOptionSelect({ input: { command }, option }) {
    if (option === ToolSelectionOption.DENY) return ToolSelectionOption.DENY;

    if (option === ToolSelectionOption.ALWAYS_ALLOW) {
      // Trust only this exact command: escape regex metacharacters and anchor,
      // so e.g. trusting `ls foo.txt` does not also allow unrelated commands via
      // substring or wildcard matching.
      ALLOWED_COMMAND_PATTERNS.push(command.trim());
    }

    return ToolSelectionOption.ALLOW;
  },

  approvalOptions({ input: { command } }) {
    return {
      title: chalk.yellow('△') + chalk.whiteBright(' Permission required'),
      options: [
        { option: ToolSelectionOption.ALLOW, text: 'Allow' },
        { option: ToolSelectionOption.DENY, text: 'Deny' },
        {
          option: ToolSelectionOption.ALWAYS_ALLOW,
          text: `Trust '${ellipsize(command, 64, Position.END)}'`,
        },
      ],
    };
  },

  formatArguments: ({ command }) => `\`\`\`bash\n${command}\n\`\`\``,

  inputToString({ input: { command, timeoutMs, description } }) {
    const timeoutStr =
      isNotNil(timeoutMs) && timeoutMs > 0
        ? ` (timeout: \`${TimeFormat.format(timeoutMs, TimeScale.MILLI_SECONDS)}\`)`
        : '';

    return `Shell \`${description}\`${timeoutStr}\n\`\`\`bash\n${command}\n\`\`\``;
  },
  outputToString({
    output: { exitCode, stderr, stdout },
    context: { command, description },
  }) {
    if (exitCode === 0) {
      // Tools like vitest report through stderr even on success, so fall back
      // to stderr when stdout is empty rather than rendering an empty fence.
      const output = isNonEmptyString(stdout, true) ? stdout : stderr;
      const lines = output.trimEnd().split('\n');

      const formattedLines = isNonEmptyArray(lines)
        ? lines
            .slice(0, Math.min(lines.length, MAX_SHOWN_OUTPUT_LINES))
            .join('\n')
        : 'exited  successfully';
      const formattedOutput = `\`\`\`plaintext
${command}
${formattedLines}
\`\`\``;

      return `Shell \`${description}\`\n${formattedOutput}`;
    }

    return `Shell \`${description}\` failed (status \`${exitCode}\`): \n${stderr.split('\n').slice(0, MAX_SHOWN_OUTPUT_LINES).join('\n')}`;
  },
});

const inputSchema = z.object({
  command: z
    .string()
    .describe(
      'The shell command to execute. Chain dependent steps with `&&` (or `;`)' +
        ' to get more done per call instead of running one command at a time.'
    ),
  cwd: z
    .string()
    .optional()
    .describe(
      'Optional working directory in which to run the command. Defaults to the process working directory.'
    ),
  description: z
    .string()
    .describe(
      'A user-facing message describing the intent of the command. Useful for overly' +
        " complicated commands that aren't self-explanatory, e.g., 'Reading some files', 'Testing some hypothesis'" +
        ' etc. Must be in as few words as possible. Be clear and concise, and no more than one sentence.'
    ),
  timeoutMs: z
    .number()
    .optional()
    .describe(
      'Maximum execution time in milliseconds before the command is killed. Defaults to 30000 (30s).'
    ),
});

const outputSchema = z.object({
  stdout: z.string().describe('Standard output captured from the command'),
  stderr: z.string().describe('Standard error captured from the command'),
  exitCode: z
    .number()
    .describe('The exit code of the command. 0 indicates success.'),
});

const DECISION_TIMEOUT_MS = 10_000;
const COMMAND_CONFIDENCE_THRESHOLD = 0.6;
const ALLOWED_COMMAND_PATTERNS: string[] = [];
const MAX_SHOWN_OUTPUT_LINES = 5;
const MAX_BUFFER_10_MB = 10 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 30_000;

export function isAllowedCommand(command: string): boolean {
  const trimmed = command.trim();
  return ALLOWED_COMMAND_PATTERNS.some(allowedCmd => allowedCmd === trimmed);
}

/**
 * Asks the decision model whether `command` is safe to run unattended. Fails
 * safe: any error, timeout, or abort is treated as "not safe" so the user is
 * still prompted rather than silently running an unvetted command.
 */
async function isCommandSafe(command: string): Promise<boolean> {
  return await decide({
    model: DECISION_MODEL_ID,
    state: command,
    questions: {
      safe: {
        type: 'boolean',
        instructions:
          'A score indicating how safe the command is to run unattended. ' +
          'A score of 0 means the command is definitely unsafe, and a score of 1 means ' +
          'the command is definitely safe. Scores between 0 and 1 indicate varying degrees of safety.',
      },
    },
    abortSignal: AbortSignal.timeout(DECISION_TIMEOUT_MS),
    providerOptions: {
      gateway: { zeroDataRetention: true },
    },
  })
    .then(res => res.answers.safe.probability >= COMMAND_CONFIDENCE_THRESHOLD)
    .catch(() => false);
}

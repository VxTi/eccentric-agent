import { isNil, isNotNil } from '@vxti/typed';
import type { Dirent } from 'node:fs';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import * as z from 'zod';
import {
  Result,
  existsAsync,
  detectLineEnding,
  LINE_BREAK,
  type FilePath,
} from '@eccentric-agent/utils';
import { createTool } from '../../tool-definition';
import { ConfigKey } from '../../../agent-base';

const MIN_LINE_NUMBER_OFFSET = 1;

export const readFile = createTool({
  internalName: 'read_file',
  acpKind: 'read',
  name: 'Read file',
  description:
    'Read one whole UTF-8 file off disk. One string back. Each line prefixed by its 1-based' +
    ' number and a tab: `<n>\\t<line>`. The numbers locate content; for edits, copy the exact' +
    " text — without these prefixes — into `replace_in_file`'s `oldString`. Attached excerpt" +
    ' blocks number lines identically, so their lines are equally valid `oldString`' +
    ' sources.\n' +
    'If the path is a directory, the result is its listing instead of file content: one entry' +
    ' name per line, sorted, subdirectories marked with a trailing `/`. `selection` does not' +
    ' apply to directories — providing one fails.\n' +
    'What is it for? The full body of one file you already know. See its shape. Pull a fact.' +
    ' Prep an edit. What is it NOT for? Learning *which* files exist beyond a single' +
    ' directory listing — that is `find_file`. Hunting text across many files — that is' +
    ' `find_in_file`.\n' +
    'Rule: invoke ONLY when the content is not in context. Already in context? Do not read it' +
    ' again. Several files to read? Issue the reads in parallel in one step.\n' +
    'A selection range ending past the last line is clamped to the end of the file. An invalid' +
    " selection fails and reports the file's total line count.",

  get inputSchema() {
    return inputSchema;
  },
  get outputSchema() {
    return outputSchema;
  },

  requiresApproval: ({ input: { filePath }, toolContext: { agent } }) => {
    if (!path.isAbsolute(filePath)) return false;

    return !agent.getConfigValue(ConfigKey.AUTO_APPROVE, false);
  },

  async handle({
    input: { filePath, selection },
    toolContext: {
      agent: { cwd },
    },
  }) {
    const absolutePath: FilePath = path.resolve(cwd, filePath);

    if (!(await existsAsync(absolutePath))) {
      return Result.Error(`File not found: \`${absolutePath}\``);
    }

    const stats = await fs.stat(absolutePath);

    if (stats.isDirectory()) {
      if (isNotNil(selection)) {
        return Result.Error(
          'Selection is not supported when reading a directory'
        );
      }
      const entries = await fs.readdir(absolutePath, { withFileTypes: true });
      return Result.Ok({
        data: {
          content: formatDirectoryEntries(entries),
          filePath: absolutePath,
        },
        context: { selection },
      });
    }

    const raw = await fs.readFile(absolutePath, 'utf8');

    const newline = detectLineEnding(raw);
    const lines = splitIntoLines(raw);

    if (!isValidSelection(selection, lines.length)) {
      return Result.Error(`Invalid selection, line count: ${lines.length}`);
    }

    const content = prefixWithLineNumbers(
      getLines(selection, lines),
      newline,
      selection ? selection.fromLineNumber - 1 : undefined
    );
    return Result.Ok({
      data: { content, filePath: absolutePath },
      context: { selection },
    });
  },

  inputToString({ input: { filePath, selection } }) {
    return `Reading \`${filePath}\`${formatSelection(selection)}`;
  },

  outputToString({
    output: { filePath },
    context: { selection },
    toolContext: {
      agent: { cwd },
    },
  }) {
    return `Read \`${path.relative(cwd, filePath)}\`${formatSelection(selection)}`;
  },
});

const inputSchema = z.object({
  filePath: z
    .string()
    .describe(
      'The relative or absolute path to the file to read, depending on whether relative is set.'
    ),
  relative: z
    .boolean()
    .optional()
    .describe(
      'Whether the path is relative to the current working directory, or absolute.'
    ),
  selection: z
    .optional(
      z.object({
        fromLineNumber: z
          .number()
          .describe(
            `The starting line position of which frame to read, starting from ${MIN_LINE_NUMBER_OFFSET}`
          ),
        lineCount: z
          .number()
          .optional()
          .describe(
            "The amount of lines to read. If it's clear that you require all lines after the starting one, " +
              ' this can be omitted'
          ),
      })
    )
    .describe(
      'Omit unless you already know the extent of the file and need only part of it;' +
        ' when in doubt, omit it and read the whole file.'
    ),
});

const outputSchema = z.object({
  content: z.string(),
  filePath: z.string(),
});

function prefixWithLineNumbers(
  lines: string[],
  newline: string,
  offset: number = 0
): string {
  const maxLineNumber = lines.length + offset;
  const width = String(maxLineNumber).length;

  return lines
    .map(
      (line, i) =>
        `${String(i + MIN_LINE_NUMBER_OFFSET + offset).padStart(width, ' ')}\t${line}`
    )
    .join(newline);
}

function isValidSelection(
  selection: z.infer<typeof inputSchema>['selection'],
  totalLines: number
): boolean {
  if (isNil(selection)) return true;

  const { fromLineNumber, lineCount } = selection;

  const isValidFromLineNumber = isWithinRange(
    fromLineNumber,
    MIN_LINE_NUMBER_OFFSET,
    totalLines
  );

  if (isNil(lineCount)) return isValidFromLineNumber;

  // A range ending past the last line is clamped by `getLines`' slice.
  return isValidFromLineNumber && lineCount >= 1;
}

function isWithinRange(input: number, min: number, max: number): boolean {
  return input >= min && input <= max;
}

function formatDirectoryEntries(entries: Dirent[]): string {
  return entries
    .map(entry => (entry.isDirectory() ? `${entry.name}/` : entry.name))
    .join('\n');
}

export function splitIntoLines(content: string): string[] {
  const lines = content.split(LINE_BREAK);
  // A trailing line terminator ends the last line; it opens no extra row,
  // so editors and this tool agree on the total line count.
  return lines[lines.length - 1] === '' ? lines.slice(0, -1) : lines;
}

function getLines(
  selection: z.infer<typeof inputSchema>['selection'],
  lines: string[]
): string[] {
  if (isNil(selection)) return lines;

  // `lines` is a 0-based array; `fromLineNumber` is 1-based, so the first
  // requested line sits at index `fromLineNumber - 1`.
  const start = selection.fromLineNumber - 1;

  const endOffset = isNotNil(selection.lineCount)
    ? start + selection.lineCount
    : undefined;

  return lines.slice(start, endOffset);
}

function formatSelection(selection: z.infer<typeof inputSchema>['selection']) {
  if (!selection) return '';
  const ending = isNotNil(selection.lineCount)
    ? selection.fromLineNumber + selection.lineCount - 1
    : '...';

  return ` (Line \`${selection.fromLineNumber}\` → \`${ending}\`)`;
}

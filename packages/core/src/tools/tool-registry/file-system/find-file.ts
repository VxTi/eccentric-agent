import { hasArrayLength, isNil } from '@vxti/typed';
import * as path from 'node:path';
import * as fs from 'node:fs';
import * as z from 'zod';
import { Result, ellipsize, Position } from '@eccentric-agent/utils';
import { createTool } from '../../tool-definition';
import { splitIntoLines } from './read-file';

const DEFAULT_IGNORED_DIRS = ['node_modules', '.git'];
const MAX_SHOWN_FILE_COUNT = 4;
const MAX_LINE_COUNTED_FILES = 25;
const MAX_LINE_COUNT_FILE_BYTES = 0.5 * 1024 * 1024; // 512KB

export const findFile = createTool({
  internalName: 'find_file',
  acpKind: 'search',
  name: 'Find file',
  description:
    'Find files on disk by name, matching their path against a glob: `**/*.ts`, `**/package.json`,' +
    ' `**/*.{spec,test}.*`. Returns matching paths relative to `directoryPath`, each with its' +
    ' `lineCount` — the same count `read_file` numbers lines by. Use `lineCount` to decide: read the file' +
    ' whole, or target a `selection` range instead of reading blindly. `lineCount` is `null` when it was' +
    ' not counted: the file exceeds the counting size cap, the match sits beyond the counting cap, or the' +
    ' file vanished between search and count.\n' +
    'What is it for? *Where* a file lives. By name. By extension. By layout. NOT for text *inside* files —' +
    ' that is `find_in_file`.\n' +
    'Rule: invoke ONLY when the path is not in context. Last resort.\n' +
    '`node_modules` and `.git` directories are skipped automatically. Pass `maxResults` for broad' +
    ' patterns; results are marked as truncated when the cap is hit. Independent searches run in' +
    ' parallel — batch them.\n' +
    'CRITICAL — turn the request into a real glob before calling. A bare name is NOT a valid pattern. It' +
    ' matches one file sitting directly in `directoryPath` and almost always returns nothing. The rules:\n' +
    '  • Bare name — "find file foo.ts", "find foo". Use `**/foo.ts`. Then it searches the whole tree,\n' +
    ' not just the root.\n' +
    '  • Extension unknown. Expand with braces: `**/foo.{ts,tsx,js,jsx,mjs,cjs}`. Pick the set that fits' +
    ' the project. Do NOT guess one extension.\n' +
    '  • Partial or fuzzy name. Wrap with `*`: `**/*foo*`, `**/*foo*.{ts,tsx}`.\n' +
    '  • Scope given — "find foo under the sources/ or modules/ folders". Put the scope in' +
    ' `directoryPath` (one call per scope), keep the pattern `**/foo.*`. Do not bake the layout into the' +
    ' pattern — do not assume `src/`, `app/`, `lib/` or any conventional folder exists. If unsure where a' +
    ' project keeps its files, search the whole tree from the project root (`directoryPath` = project' +
    ' root) instead of guessing a directory.\n' +
    '  • Extension only — "all yaml files". Use `**/*.{yml,yaml}`.\n' +
    'Unsure? Go broader. `**/`. Braces. Extra matches beat no matches.',

  get inputSchema() {
    return inputSchema;
  },
  get outputSchema() {
    return outputSchema;
  },

  async handle({
    input: { pattern, directoryPath, maxResults },
    toolContext: {
      agent: { cwd },
    },
  }) {
    const dirPath = path.resolve(cwd, directoryPath);

    const files = (
      await Array.fromAsync(fs.promises.glob(pattern, { cwd: dirPath }))
    ).filter(file => !isIgnored(file));
    const results = files.slice(0, maxResults);
    const truncated = files.length > results.length;

    return Result.Ok({
      data: { files: await withLineCounts(results, dirPath) },
      context: { pattern, truncated },
    });
  },

  inputToString: ({ input: { pattern, directoryPath } }) =>
    `Looking for file pattern \`${pattern}\` in \`${directoryPath}\``,

  outputToString({
    output: { files },
    context: { pattern, truncated },
  }): string {
    if (hasArrayLength(files, 0)) {
      return `No files found with name matching pattern \`${pattern}\``;
    }

    const limitVisibleFiles = files.length > MAX_SHOWN_FILE_COUNT;

    const shownFiles = limitVisibleFiles
      ? files.slice(0, MAX_SHOWN_FILE_COUNT)
      : files;

    const formattedFiles = shownFiles
      .map(
        file =>
          `- **${ellipsize(file.path, 40, Position.MIDDLE)}**${formatLineCount(
            file.lineCount
          )}`
      )
      .join('\n');
    return `Found ${files.length} file${files.length !== 1 ? 's' : ''} matching ${pattern}:\n\n${formattedFiles}${
      limitVisibleFiles
        ? `
... and ${files.length - MAX_SHOWN_FILE_COUNT} more`
        : ''
    }${truncatedNotice(truncated)}`;
  },
});

function truncatedNotice(truncated: boolean): string {
  if (!truncated) return '';
  return (
    '\n\nResults were truncated by `maxResults`. Raise `maxResults` or narrow the pattern to' +
    ' find the rest.'
  );
}

function isIgnored(entryPath: string): boolean {
  return entryPath
    .split('/')
    .some(segment => DEFAULT_IGNORED_DIRS.includes(segment));
}

const inputSchema = z.object({
  directoryPath: z
    .string()
    .describe('The directory path in which to search files in'),
  pattern: z
    .string()
    .describe(
      'A glob pattern (NOT a bare filename) used to match file paths under `directoryPath`. Must use glob' +
        ' syntax: `**/` for recursive descent, `*` for wildcard, `{a,b,c}` for alternatives. Examples:' +
        ' `**/foo.ts` (file named foo.ts anywhere in the tree), `**/foo.{ts,tsx,js}` (foo with any of these' +
        ' extensions), `**/*foo*` (any file whose name contains "foo"). Do not assume any conventional' +
        ' folder layout (`src/`, `lib/`, `app/`, ...) exists — if the folder is unknown, search the whole' +
        ' tree from the project root instead. A pattern like `foo.ts` on its own only matches a file' +
        ' literally at the root of `directoryPath` and will almost always return nothing — prefix with' +
        ' `**/` instead.'
    ),
  maxResults: z
    .number()
    .optional()
    .describe(
      'The maximum number of results to return. Optional: when omitted, every match is returned.' +
        ' For broad or vague patterns, pass a smaller limit — results are marked as truncated when' +
        ' the cap is hit.'
    ),
});

const outputSchema = z.object({
  files: z.array(
    z.object({
      path: z
        .string()
        .describe('A file path relative to the searched `directoryPath`'),
      lineCount: z
        .number()
        .nullable()
        .describe(
          'Total lines of the file, numbered the same way `read_file` numbers them.' +
            ' `null` when not counted: the file exceeds the counting size cap, the match' +
            ' sits beyond the counting cap, or the file vanished between search and count.'
        ),
    })
  ),
});

async function withLineCounts(
  files: string[],
  dirPath: string
): Promise<MatchedFile[]> {
  const counted = files.slice(0, MAX_LINE_COUNTED_FILES);
  const counts = await Promise.all(
    counted.map(file => countLines(path.join(dirPath, file)))
  );

  return [
    ...counted.map((file, index) => ({
      path: file,
      lineCount: counts[index] ?? null,
    })),
    ...files
      .slice(counted.length)
      .map(file => ({ path: file, lineCount: null })),
  ];
}

type MatchedFile = z.infer<typeof outputSchema>['files'][number];

async function countLines(absolutePath: string): Promise<number | null> {
  try {
    const stats = await fs.promises.stat(absolutePath);
    if (stats.size > MAX_LINE_COUNT_FILE_BYTES) return null;

    const raw = await fs.promises.readFile(absolutePath, 'utf8');
    return splitIntoLines(raw).length;
  } catch {
    return null;
  }
}

function formatLineCount(lineCount: number | null): string {
  if (isNil(lineCount)) return '';
  return ` (${lineCount} ${lineCount === 1 ? 'line' : 'lines'})`;
}

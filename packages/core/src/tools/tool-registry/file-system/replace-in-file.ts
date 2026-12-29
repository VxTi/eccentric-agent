import { isEmptyString, isNil, isNotNil, isNonEmptyArray } from '@vxti/typed';
import { readFile, realpath, writeFile } from 'fs/promises';
import { escapeRegExp, last, range, sumBy } from 'lodash-es';
import path from 'node:path';
import * as z from 'zod';
import {
  Result,
  makeDiffMessagePart,
  detectLineEnding,
  levenshteinDistance,
  toUnixLineEndings,
} from '@eccentric-agent/utils';
import { ConfigKey } from '../../../agent-base';
import { createTool } from '../../tool-definition';

const MAX_DIFF_PREVIEW_LINES = 5;
const MAX_LISTED_MATCH_LINES = 5;
/** Share of the compared characters that must survive unedited for a fuzzy match. */
const FUZZY_SIMILARITY_THRESHOLD = 0.9;
/** Below this many non-whitespace characters, a fuzzy match is too likely to be a false positive. */
const FUZZY_MIN_CONTENT_LENGTH = 10;
/**
 * Bounds on the work one fuzzy search may do. The comparison cap alone is not
 * enough: every window also costs bookkeeping that the comparison count cannot
 * see, so a file of short lines can run out of time with comparisons still to
 * spare, which is why the window count gets its own cap.
 */
const FUZZY_MAX_COMPARISONS = 120_000_000;
const FUZZY_MAX_WINDOWS = 200_000;
const PERCENT = 100;
/** Punctuation that may be surrounded by any amount of whitespace in a token match. */
const TOKEN_DELIMITERS = '()[]{}<>:=,;';
const LEADING_INDENTATION = /^[ \t]*/;
const DELIMITER_SPLIT = new RegExp(`([${escapeRegExp(TOKEN_DELIMITERS)}])`);
/** Errnos that mean the path holds no file, whichever call reported them. */
const MISSING_FILE_ERRNOS: ReadonlySet<string> = new Set(['ENOENT', 'ENOTDIR']);
/** Marking a line as claimed by a kept run in the coverage array. */
const COVERED = 1;

/**
 * Tail of the queue of in-flight edits per file, keyed by canonical path so
 * concurrent calls targeting the same file (including via symlinks or relative
 * path variants) run their read-modify-write cycles one after another.
 */
const fileLocks = new Map<string, Promise<void>>();

export const replaceInFile = createTool({
  internalName: 'replace_in_file',
  name: 'Replace in file',
  acpKind: 'edit',
  description:
    'Replaces an exact occurrence of `oldString` in `filePath` with `newString`. Copy' +
    ' `oldString` verbatim from file content already in context — `read_file` output' +
    ' or attached excerpt blocks, which number lines identically — without the' +
    ' `<n>\\t` line-number prefixes and including its indentation; it must match exactly' +
    ' once unless `replaceAll` is set.\n\n' +
    'Rules:\n' +
    '  • Multiple matches are rejected with the matching line numbers; include more' +
    ' surrounding lines in `oldString` to make it unique, or set `replaceAll` to' +
    ' replace every occurrence.\n' +
    '  • No exact match: a fallback matches whole lines ignoring leading/trailing' +
    ' whitespace per line.\n' +
    '  • Still no match: a fallback matches the same tokens with any whitespace, including' +
    ' line breaks, between them.\n' +
    '  • Still no match (and `replaceAll` unset): a fuzzy fallback replaces the single' +
    ` run of lines at least ${FUZZY_SIMILARITY_THRESHOLD * PERCENT}% similar to` +
    ' `oldString`, tolerating small edits made to the file since it was read.\n' +
    '  • Fallback matches re-indent `newString` to the indentation of the matched text.\n' +
    '  • Still no match: re-read the file — it has changed on disk.\n' +
    '  • An edit that would leave the file unchanged is rejected.\n' +
    '  • `newString` may be empty to delete the match. Line endings and content' +
    ' outside the match are preserved.',

  get inputSchema() {
    return inputSchema;
  },
  get outputSchema() {
    return outputSchema;
  },

  requiresApproval: ({ toolContext: { agent } }) => {
    return !agent.getConfigValue(ConfigKey.AUTO_APPROVE, false);
  },

  handle: async ({
    input: { filePath, oldString, newString, replaceAll = false },
    toolContext: {
      agent: { cwd },
      signal,
    },
  }) => {
    if (isEmptyString(oldString)) {
      return Result.Error('`oldString` is empty.');
    }

    if (toUnixLineEndings(oldString) === toUnixLineEndings(newString)) {
      return Result.Error(
        '`oldString` and `newString` are identical; nothing to replace.'
      );
    }

    const absolutePath = path.resolve(cwd, filePath);
    const lockKey = await resolveLockKey(absolutePath);

    try {
      return await withFileLock(lockKey, signal, () =>
        editUnderLock({
          filePath,
          absolutePath,
          oldString,
          newString,
          replaceAll,
          signal,
        })
      );
    } catch (cause) {
      if (cause instanceof EditAbortedError) {
        return Result.Error(
          `Edit to \`${filePath}\` was aborted before completion.`
        );
      }
      throw cause;
    }
  },

  formatArguments({ filePath, oldString, newString, replaceAll }) {
    const scope = replaceAll ? ' (all occurrences)' : '';
    return (
      `Editing \`${path.basename(filePath)}\`${scope}:\n\n` +
      '```\n' +
      `${ellipsizeLines(oldString)}\n...\n${ellipsizeLines(newString)}\n` +
      '```'
    );
  },

  inputToString({ input: { filePath } }) {
    return `Editing \`${path.basename(filePath)}\``;
  },

  outputToString({ output: { filePath, matchKind, occurrences, similarity } }) {
    const fileName = path.basename(filePath);
    const notes = [
      occurrences > 1 ? `Replaced ${occurrences} occurrences.` : undefined,
      describeMatchKind(matchKind, similarity),
    ].filter(isNotNil);
    const noteBlock = notes.map(note => `\n\n${note}`).join('');
    return `Edited \`${fileName}\`${noteBlock}`;
  },

  outputToParts({ output: { filePath }, context: { previous, current } }) {
    const before = toUnixLineEndings(previous);
    const after = toUnixLineEndings(current);
    return [makeDiffMessagePart(filePath, before, after)];
  },
});

const inputSchema = z.object({
  filePath: z
    .string()
    .describe(
      'The path of the file to edit. May be absolute or relative to the working directory.'
    ),
  oldString: z
    .string()
    .describe(
      'The exact text to replace. Must appear in the file exactly once, including' +
        ' indentation, unless `replaceAll` is set. Copy it verbatim from file content' +
        ' already in context — `read_file` output or attached excerpts, both numbered' +
        ' as `<n>\\t` — without the line-number prefixes.'
    ),
  newString: z
    .string()
    .describe(
      'The text to put in place of `oldString`. May span multiple lines separated by' +
        ' `\\n`, or be empty to delete `oldString` entirely. Content outside the match' +
        " is preserved, as are the file's line endings and trailing-newline state."
    ),
  replaceAll: z
    .boolean()
    .optional()
    .describe(
      'Replace every occurrence of `oldString` instead of requiring a unique match.' +
        ' Defaults to false. Fuzzy matching is never applied when set.'
    ),
});

const outputSchema = z.object({
  filePath: z.string(),
  startLine: z.number(),
  matchKind: z.enum(['exact', 'whitespace', 'token', 'fuzzy']),
  occurrences: z.number(),
  similarity: z.number().optional(),
});

type MatchKind = z.infer<typeof outputSchema>['matchKind'];

interface EditRequest {
  filePath: string;
  absolutePath: string;
  oldString: string;
  newString: string;
  replaceAll: boolean;
  signal: AbortSignal;
}

/** Reads the file, so the read is part of the locked section and sees earlier committed edits. */
async function editUnderLock({
  filePath,
  absolutePath,
  oldString,
  newString,
  replaceAll,
  signal,
}: EditRequest) {
  let original: string;
  try {
    original = await readFile(absolutePath, 'utf-8');
  } catch (cause) {
    return Result.Error(describeIoFailure('read', absolutePath, cause));
  }

  const content = toUnixLineEndings(original);
  const oldStringUnix = toUnixLineEndings(oldString);
  const context: MatchContext = {
    content,
    oldString: oldStringUnix,
    newString: toUnixLineEndings(newString),
    replaceAll,
    filePath,
    file: splitFileLines(content),
    oldLines: unanchoredLines(oldStringUnix).map(line => line.trim()),
  };

  for (const matcher of MATCHERS) {
    const attempt = matcher(context);
    if (attempt.status === 'rejected') return Result.Error(attempt.error);
    if (attempt.status === 'applied') {
      if (attempt.edit.updated === context.content) {
        return Result.Error(describeUnchanged(filePath, attempt.edit));
      }
      return writeResult({
        filePath,
        absolutePath,
        original,
        signal,
        edit: {
          ...attempt.edit,
          updated: convertLineEndings(
            attempt.edit.updated,
            detectLineEnding(original)
          ),
        },
      });
    }
  }

  return Result.Error(describeNotFound(filePath, replaceAll));
}

function describeMatchKind(
  matchKind: MatchKind,
  similarity: number | undefined
): string | undefined {
  if (matchKind === 'whitespace') {
    return 'Matched ignoring per-line indentation; whole lines were replaced and re-indented.';
  }
  if (matchKind === 'token') {
    return 'Matched ignoring whitespace between tokens; the replacement was re-indented.';
  }
  if (matchKind === 'fuzzy') {
    return (
      `Fuzzy-matched at ${toPercent(similarity ?? 0)}% similarity; whole lines` +
      ' were replaced.'
    );
  }
  return undefined;
}

/** Matchers see the file, `oldString` and `newString` with `\n` line endings only. */
interface MatchContext {
  content: string;
  oldString: string;
  newString: string;
  replaceAll: boolean;
  filePath: string;
  file: FileLines;
  oldLines: string[];
}

interface Edit {
  updated: string;
  startLine: number;
  occurrences: number;
  matchKind: MatchKind;
  similarity?: number;
}

type MatchAttempt =
  | { status: 'applied'; edit: Edit }
  | { status: 'rejected'; error: string }
  | { status: 'unmatched' };

const UNMATCHED: MatchAttempt = { status: 'unmatched' };

const MATCHERS: ReadonlyArray<(context: MatchContext) => MatchAttempt> = [
  matchExact,
  matchIgnoringIndentation,
  matchTokens,
  matchFuzzy,
];

interface WriteRequest {
  filePath: string;
  absolutePath: string;
  original: string;
  signal: AbortSignal;
  edit: Edit;
}

async function writeResult({
  filePath,
  absolutePath,
  original,
  signal,
  edit: { updated, ...summary },
}: WriteRequest) {
  // The signal is not passed to `writeFile`: doing so could truncate the file
  // mid-write. This is the last point at which nothing has been written.
  if (signal.aborted) {
    return Result.Error(
      `Edit to \`${filePath}\` was aborted before writing; nothing was written.`
    );
  }

  try {
    await writeFile(absolutePath, updated, 'utf-8');
  } catch (cause) {
    return Result.Error(describeIoFailure('write', absolutePath, cause));
  }

  return Result.Ok({
    data: { filePath, ...summary },
    context: { previous: original, current: updated },
  });
}

function applied(edit: Edit): MatchAttempt {
  return { status: 'applied', edit };
}

function rejected(error: string): MatchAttempt {
  return { status: 'rejected', error };
}

function guardUnique({
  count,
  replaceAll,
  describeTooMany,
  apply,
}: {
  count: number;
  replaceAll: boolean;
  describeTooMany: () => string;
  apply: () => Edit;
}): MatchAttempt {
  if (count === 0) return UNMATCHED;
  if (count > 1 && !replaceAll) return rejected(describeTooMany());
  return applied(apply());
}

function matchExact({
  content,
  oldString,
  newString,
  replaceAll,
  filePath,
}: MatchContext): MatchAttempt {
  const occurrences = countOccurrences(content, oldString);

  return guardUnique({
    count: occurrences,
    replaceAll,
    describeTooMany: () =>
      describeTooManyMatches(
        filePath,
        '',
        occurrences,
        matchLineNumbers(content, oldString)
      ),
    apply: () => ({
      updated: content.split(oldString).join(newString),
      startLine: lineNumberAt(content, content.indexOf(oldString)),
      occurrences,
      matchKind: 'exact',
    }),
  });
}

/**
 * Whole-line fallback: every line of `oldString` must equal a consecutive run
 * of file lines up to leading/trailing whitespace.
 */
function matchIgnoringIndentation({
  file,
  oldLines,
  newString,
  replaceAll,
  filePath,
}: MatchContext): MatchAttempt {
  if (oldLines.every(line => isEmptyString(line))) {
    return rejected('`oldString` contains no content to match.');
  }

  const width = oldLines.length;
  const starts = nonOverlapping(
    windowStarts(file.lines, width).filter(start =>
      oldLines.every((line, i) => file.lines[start + i]?.trim() === line)
    ),
    start => start,
    width,
    file.lines.length
  );

  return guardUnique({
    count: starts.length,
    replaceAll,
    describeTooMany: () =>
      describeTooManyMatches(
        filePath,
        ' (ignoring indentation)',
        starts.length,
        starts.map(start => start + 1)
      ),
    apply: () => ({
      updated: replaceWindows({ file, starts, width, newString }),
      startLine: starts[0]! + 1,
      occurrences: starts.length,
      matchKind: 'whitespace',
    }),
  });
}

/**
 * Token fallback: the tokens of `oldString` in order, starting a line, with any
 * whitespace between them — so re-wrapped lines and changed spacing around
 * punctuation still match.
 */
function matchTokens({
  content,
  oldString,
  newString,
  replaceAll,
  filePath,
}: MatchContext): MatchAttempt {
  const pattern = tokenPattern(oldString);
  if (isNil(pattern)) return UNMATCHED;

  const matches = [...content.matchAll(pattern)];

  return guardUnique({
    count: matches.length,
    replaceAll,
    describeTooMany: () =>
      describeTooManyMatches(
        filePath,
        ' (ignoring whitespace)',
        matches.length,
        matches.map(match => lineNumberAt(content, match.index))
      ),
    apply: () => {
      const newLines = linesOf(newString);
      let updated = content;
      for (const match of [...matches].reverse()) {
        const [matchedText, indentation = ''] = match;
        updated =
          updated.slice(0, match.index) +
          reindent(newLines, indentation).join('\n') +
          updated.slice(match.index + matchedText.length);
      }

      return {
        updated,
        startLine: lineNumberAt(content, matches[0]!.index),
        occurrences: matches.length,
        matchKind: 'token',
      };
    },
  });
}

function tokenPattern(oldString: string): RegExp | undefined {
  const tokens = oldString
    .split(/\s+/)
    .flatMap(word => word.split(DELIMITER_SPLIT))
    .filter(token => !isEmptyString(token));
  if (!isNonEmptyArray(tokens)) return undefined;

  const body = tokens
    .map((token, i) => {
      const previous = tokens[i - 1];
      if (isNil(previous)) return escapeRegExp(token);
      // Two adjacent words were only split because whitespace separated them.
      const separator =
        isDelimiter(previous) || isDelimiter(token) ? '\\s*' : '\\s+';
      return separator + escapeRegExp(token);
    })
    .join('');
  return new RegExp(`^([ \\t]*)${body}`, 'gm');
}

function isDelimiter(token: string): boolean {
  return token.length === 1 && TOKEN_DELIMITERS.includes(token);
}

/**
 * Similarity fallback for a file edited since it was read: the unique run of
 * lines, as many as `oldString` has, whose trimmed text is within
 * {@link FUZZY_SIMILARITY_THRESHOLD} of it by edit distance.
 */
function matchFuzzy({
  file,
  oldLines,
  newString,
  replaceAll,
  filePath,
}: MatchContext): MatchAttempt {
  if (replaceAll) return UNMATCHED;

  const width = oldLines.length;

  if (
    !isWithinFuzzyBudget({
      contentLength: sumBy(oldLines, line => line.replace(/\s/g, '').length),
      comparisons:
        file.lines.length * sumBy(oldLines, line => line.length ** 2),
      windows: file.lines.length,
    })
  ) {
    return UNMATCHED;
  }

  const candidates = windowStarts(file.lines, width)
    .map(start => ({
      start,
      similarity: windowSimilarity(
        file.lines.slice(start, start + width),
        oldLines
      ),
    }))
    .filter(hasSimilarity)
    .sort((a, b) =>
      b.similarity === a.similarity
        ? a.start - b.start
        : b.similarity - a.similarity
    );

  const distinct = nonOverlapping(
    candidates,
    candidate => candidate.start,
    width,
    file.lines.length
  );

  return guardUnique({
    count: distinct.length,
    replaceAll: false,
    describeTooMany: () => {
      const lineNumbers = distinct
        .map(candidate => candidate.start + 1)
        .sort((a, b) => a - b);
      return (
        `\`oldString\` was not found exactly in \`${filePath}\` and resembles` +
        ` ${lineNumbers.length} places (lines ${formatLineNumbers(lineNumbers)}).` +
        ' Re-read the file and retry with its current content.'
      );
    },
    apply: () => {
      const best = distinct[0]!;
      return {
        updated: replaceWindows({
          file,
          starts: [best.start],
          width,
          newString,
        }),
        startLine: best.start + 1,
        occurrences: 1,
        matchKind: 'fuzzy',
        similarity: best.similarity,
      };
    },
  });
}

interface FuzzyBudget {
  contentLength: number;
  comparisons: number;
  windows: number;
}

/** Whether a fuzzy search is small enough to be worth running at all. */
function isWithinFuzzyBudget({
  contentLength,
  comparisons,
  windows,
}: FuzzyBudget): boolean {
  if (contentLength < FUZZY_MIN_CONTENT_LENGTH) return false;
  if (comparisons > FUZZY_MAX_COMPARISONS) return false;
  return windows <= FUZZY_MAX_WINDOWS;
}

function hasSimilarity<T extends { similarity: number | undefined }>(
  candidate: T
): candidate is T & { similarity: number } {
  return isNotNil(candidate.similarity);
}

/**
 * Share of characters left unedited between the trimmed `fileLines` and
 * `oldLines`, or `undefined` once it provably falls below the threshold. The
 * length difference bounds the distance from below, so most windows are
 * dismissed without computing any distance at all.
 */
function windowSimilarity(
  fileLines: string[],
  oldLines: string[]
): number | undefined {
  const pairs = oldLines.map((oldLine, i) => ({
    fileLine: fileLines[i]?.trim() ?? '',
    oldLine,
  }));
  const comparedLength = sumBy(pairs, ({ fileLine, oldLine }) =>
    Math.max(fileLine.length, oldLine.length)
  );
  if (comparedLength === 0) return undefined;

  const editBudget = (1 - FUZZY_SIMILARITY_THRESHOLD) * comparedLength;

  const lengthGap = sumBy(pairs, ({ fileLine, oldLine }) =>
    Math.abs(fileLine.length - oldLine.length)
  );
  if (lengthGap > editBudget) return undefined;

  let distance = 0;
  for (const { fileLine, oldLine } of pairs) {
    distance += levenshteinDistance(fileLine, oldLine);
    if (distance > editBudget) return undefined;
  }
  return 1 - distance / comparedLength;
}

interface FileLines {
  lines: string[];
  hadTrailingNewline: boolean;
}

function splitFileLines(content: string): FileLines {
  const hadTrailingNewline = content.endsWith('\n');
  const lines = content.split('\n');
  if (hadTrailingNewline) lines.pop();
  return { lines, hadTrailingNewline };
}

/** Lines of `text`; a trailing line break adds no line of its own. */
function linesOf(text: string): string[] {
  const lines = text.split('\n');
  if (last(lines) === '') lines.pop();
  return lines;
}

/**
 * Lines of `oldString`, additionally minus a leading empty line: it only
 * anchors the text at a line boundary, so `\nfoo` must still match a line
 * `foo` at the start of the file.
 */
function unanchoredLines(oldString: string): string[] {
  const lines = linesOf(oldString);
  if (lines[0] === '') lines.shift();
  return lines;
}

function windowStarts(lines: string[], width: number): number[] {
  return range(0, Math.max(lines.length - width + 1, 0));
}

/**
 * Keeps each run of `width` lines unless it overlaps one already kept, in the
 * order the runs arrive: the first of a cluster of overlapping runs wins, which
 * is the earliest for ascending runs and the best for similarity-ordered ones.
 * Which lines are taken is recorded per line rather than per kept run, so a run
 * is settled in `width` steps whatever order the runs arrive in. Scanning the
 * kept runs instead would be quadratic, and a file every line of which is
 * similar spends its whole budget on that scan.
 */
function nonOverlapping<T>(
  runs: T[],
  startOf: (run: T) => number,
  width: number,
  lineCount: number
): T[] {
  const covered = new Uint8Array(lineCount);
  const kept: T[] = [];
  for (const run of runs) {
    const start = startOf(run);
    if (anyLineCovered(covered, start, width)) continue;
    covered.fill(COVERED, start, start + width);
    kept.push(run);
  }
  return kept;
}

function anyLineCovered(
  covered: Uint8Array,
  start: number,
  width: number
): boolean {
  for (let i = start; i < start + width; i++) {
    if (covered[i] === COVERED) return true;
  }
  return false;
}

interface ReplaceWindowsRequest {
  file: FileLines;
  starts: number[];
  width: number;
  newString: string;
}

function replaceWindows({
  file: { lines, hadTrailingNewline },
  starts,
  width,
  newString,
}: ReplaceWindowsRequest): string {
  const newLines = linesOf(newString);

  const updatedLines = [...lines];
  for (const start of [...starts].reverse()) {
    const indentation = indentationOf(lines.slice(start, start + width));
    updatedLines.splice(start, width, ...reindent(newLines, indentation));
  }

  const updated = updatedLines.join('\n');
  return hadTrailingNewline && isNonEmptyArray(updatedLines)
    ? `${updated}\n`
    : updated;
}

/** Indentation of the first non-blank line. */
function indentationOf(lines: string[]): string {
  const firstContentLine = lines.find(line => !isEmptyString(line.trim()));
  return firstContentLine?.match(LEADING_INDENTATION)?.[0] ?? '';
}

/**
 * Moves `lines` to `indentation`, keeping their indentation relative to their
 * first non-blank line; lines indented less than it are aligned with it.
 */
function reindent(lines: string[], indentation: string): string[] {
  const reference = indentationOf(lines);
  return lines.map(line => {
    if (isEmptyString(line.trim())) return '';
    const body = line.startsWith(reference)
      ? line.slice(reference.length)
      : line.trimStart();
    return indentation + body;
  });
}

/** Non-overlapping occurrence count of `needle` in `haystack`. */
function countOccurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

function convertLineEndings(text: string, newline: string): string {
  return toUnixLineEndings(text).replace(/\n/g, newline);
}

/** 1-based line number of the character at `index`. */
function lineNumberAt(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i++) {
    if (text[i] === '\n') line++;
  }
  return line;
}

/** Line numbers of the first {@link MAX_LISTED_MATCH_LINES} occurrences of `needle`. */
function matchLineNumbers(content: string, needle: string): number[] {
  const lineNumbers: number[] = [];
  let index = content.indexOf(needle);
  while (index !== -1 && lineNumbers.length < MAX_LISTED_MATCH_LINES) {
    lineNumbers.push(lineNumberAt(content, index));
    index = content.indexOf(needle, index + needle.length);
  }
  return lineNumbers;
}

function formatLineNumbers(lineNumbers: number[]): string {
  return lineNumbers.slice(0, MAX_LISTED_MATCH_LINES).join(', ');
}

function describeTooManyMatches(
  filePath: string,
  qualifier: string,
  count: number,
  lineNumbers: number[]
): string {
  return (
    `\`oldString\`${qualifier} matches ${count} times in \`${filePath}\`` +
    ` (lines ${formatLineNumbers(lineNumbers)}). Add surrounding lines to make it` +
    ' unique, or set `replaceAll` to replace every occurrence.'
  );
}

function describeNotFound(filePath: string, replaceAll: boolean): string {
  const searched = replaceAll
    ? 'not even ignoring whitespace (fuzzy matching is not applied with `replaceAll`)'
    : 'not even ignoring whitespace or allowing for small edits';
  return (
    `\`oldString\` was not found in \`${filePath}\`, ${searched}.` +
    ' The file may have changed; re-read it and retry.'
  );
}

function describeUnchanged(
  filePath: string,
  { matchKind, startLine }: Edit
): string {
  return (
    `\`oldString\` matched in \`${filePath}\` (line ${startLine}, ${matchKind} match),` +
    ' but replacing it leaves the file unchanged: the text there already reads as' +
    ' `newString`, because the replacement is re-indented before comparison.' +
    ' Nothing was written; re-read the file and check the edit is still needed.'
  );
}

function toPercent(fraction: number): number {
  return Math.round(fraction * PERCENT);
}

/**
 * Canonical lock key for `absolutePath`: symlinks are followed when the target
 * exists, otherwise the canonical parent directory anchors the basename, so a
 * file that does not exist yet still gets a stable key.
 */
async function resolveLockKey(absolutePath: string): Promise<string> {
  const target = await realpath(absolutePath).catch(() => undefined);
  if (isNotNil(target)) return target;

  const parent = await realpath(path.dirname(absolutePath)).catch(
    () => undefined
  );
  return isNil(parent)
    ? path.normalize(absolutePath)
    : path.join(parent, path.basename(absolutePath));
}

/**
 * Runs `task` once every earlier operation on `lockKey` has settled. If
 * `signal` aborts while waiting, rejects without running `task`; the lock
 * is released either way so later waiters are never stuck behind it.
 */
async function withFileLock<T>(
  lockKey: string,
  signal: AbortSignal,
  task: () => Promise<T>
): Promise<T> {
  const previous = fileLocks.get(lockKey) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>(resolve => {
    release = resolve;
  });
  const tail = previous.then(() => current);
  fileLocks.set(lockKey, tail);

  // Abort is listed first: `Promise.race` settles on the first already-settled
  // input, so an aborted signal must win even when the queue is free.
  const abort = rejectOnAbort(signal);
  try {
    await Promise.race([abort.promise, previous]);
    return await task();
  } finally {
    abort.dispose();
    release();
    if (fileLocks.get(lockKey) === tail) {
      fileLocks.delete(lockKey);
    }
  }
}

interface AbortRace {
  promise: Promise<never>;
  dispose: () => void;
}

/**
 * Rejects with the abort reason, and hands back the listener so the waiter can
 * detach it once the race settles. Leaving it attached would pile one listener
 * per edit onto the signal, and the next abort would reject a promise nobody
 * is awaiting.
 */
function rejectOnAbort(signal: AbortSignal): AbortRace {
  // `Promise.withResolvers` would be tidier but needs Node 22, which nothing in
  // this repo declares; the executor runs synchronously, so capturing `reject`
  // in the closure costs only the definite-assignment assertion.
  let rejectAbort!: (reason: unknown) => void;
  const promise = new Promise<never>((_, reject) => {
    rejectAbort = reject;
  });
  const onAbort = (): void => rejectAbort(abortError(signal));

  if (signal.aborted) onAbort();
  else signal.addEventListener('abort', onAbort, { once: true });

  return {
    promise,
    dispose: () => signal.removeEventListener('abort', onAbort),
  };
}

/**
 * The only failure this tool reports as an interruption. Keeping it a distinct
 * type is what lets the caller tell an abort from a real filesystem error that
 * happened to be thrown while the signal was already aborted.
 */
class EditAbortedError extends Error {
  override readonly name = 'EditAbortedError';
}

function abortError(signal: AbortSignal): EditAbortedError {
  const reason: unknown = signal.reason;
  return new EditAbortedError(
    reason instanceof Error
      ? reason.message
      : 'The edit operation was aborted.',
    { cause: reason }
  );
}

/** Ellipsizes to the last `MAX_DIFF_PREVIEW_LINES` lines. */
function ellipsizeLines(text: string): string {
  const lines = text.split('\n');
  return lines.length > MAX_DIFF_PREVIEW_LINES
    ? `...${lines.slice(-MAX_DIFF_PREVIEW_LINES).join('\n')}`
    : text;
}

/**
 * Frames a filesystem failure so the model can act on it: the file concerned is
 * named absolutely and the underlying detail is kept, so an unexpected
 * `EACCES` or `EISDIR` is never reported as a missing file, and a non-`Error`
 * throw is surfaced rather than reduced to a generic one.
 */
function describeIoFailure(
  action: 'read' | 'write',
  absolutePath: string,
  cause: unknown
): string {
  const code = errnoOf(cause);
  const headline =
    isNotNil(code) && MISSING_FILE_ERRNOS.has(code)
      ? `No file exists at \`${absolutePath}\``
      : `Could not ${action} \`${absolutePath}\``;

  return `${headline} (${detailOf(cause)}).`;
}

/** The errno a filesystem call failed with, when it carried one. */
function errnoOf(cause: unknown): string | undefined {
  if (!(cause instanceof Error)) return undefined;

  const { code } = cause as { code?: unknown };
  return typeof code === 'string' ? code : undefined;
}

/**
 * What actually went wrong, minus the errno token: `ENOENT: no such file or
 * directory, open '/x'` reads back as `no such file or directory, open '/x'`,
 * keeping the detail without echoing back the code it names.
 */
function detailOf(cause: unknown): string {
  if (!(cause instanceof Error)) return String(cause);

  const code = errnoOf(cause);
  const prefix = isNil(code) ? '' : `${code}: `;
  if (!cause.message.startsWith(prefix)) return cause.message;

  return cause.message.slice(prefix.length);
}

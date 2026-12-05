import { isNonEmptyString, isNotNil } from '@vxti/typed';

export interface UnifiedFileDiff {
  /**
   * The path after `b/` in the `+++` header, or — for deletions, whose `+++`
   * header is `/dev/null` — the path after `a/` in the `---` header.
   */
  filePath: string;
  before: string;
  after: string;
}

interface DiffHunk {
  oldStart: number;
  newStart: number;
  lines: string[];
}

interface DiffSection {
  oldPath: string;
  newPath: string;
  hunks: DiffHunk[];
}

const SECTION_PREFIX = 'diff --git ';
const OLD_HEADER_PREFIX = '--- ';
const NEW_HEADER_PREFIX = '+++ ';
const DEV_NULL = '/dev/null';
const OLD_PATH_PREFIX = 'a/';
const NEW_PATH_PREFIX = 'b/';

const HUNK_HEADER = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

export function parseUnifiedDiff(diffText: string): UnifiedFileDiff[] {
  return splitIntoSections(diffText)
    .map(parseSection)
    .filter((section): section is DiffSection => isNotNil(section))
    .map(reconstructFile);
}

function splitIntoSections(diffText: string): string[][] {
  const sections: string[][] = [];
  let current: string[] | undefined;

  for (const line of diffText.split('\n')) {
    if (line.startsWith(SECTION_PREFIX)) {
      current = [];
      sections.push(current);
    }

    if (current) current.push(line);
  }

  return sections;
}

function parseSection(lines: string[]): DiffSection | undefined {
  let oldPath: string | undefined;
  let newPath: string | undefined;
  let currentHunk: DiffHunk | undefined;
  const hunks: DiffHunk[] = [];

  for (const line of lines) {
    const headerMatch = HUNK_HEADER.exec(line);

    if (headerMatch) {
      currentHunk = {
        oldStart: Number(headerMatch[1]),
        newStart: Number(headerMatch[2]),
        lines: [],
      };
      hunks.push(currentHunk);
      continue;
    }

    if (currentHunk) {
      currentHunk.lines.push(line);
      continue;
    }

    if (line.startsWith(OLD_HEADER_PREFIX)) {
      oldPath = line.slice(OLD_HEADER_PREFIX.length);
    } else if (line.startsWith(NEW_HEADER_PREFIX)) {
      newPath = line.slice(NEW_HEADER_PREFIX.length);
    }
  }

  if (
    !isNonEmptyString(oldPath) ||
    !isNonEmptyString(newPath) ||
    hunks.length === 0
  ) {
    return undefined;
  }

  return { oldPath, newPath, hunks };
}

function reconstructFile(section: DiffSection): UnifiedFileDiff {
  const before = new Map<number, string>();
  const after = new Map<number, string>();

  for (const hunk of section.hunks) {
    applyHunk(hunk, before, after);
  }

  return {
    filePath: resolveFilePath(section),
    before: joinSparseLines(before),
    after: joinSparseLines(after),
  };
}

function applyHunk(
  hunk: DiffHunk,
  before: Map<number, string>,
  after: Map<number, string>
): void {
  let oldIndex = hunk.oldStart - 1;
  let newIndex = hunk.newStart - 1;

  for (const line of hunk.lines) {
    const marker = line.charAt(0);
    const content = line.slice(1);

    if (marker === ' ') {
      before.set(oldIndex++, content);
      after.set(newIndex++, content);
    } else if (marker === '-') {
      before.set(oldIndex++, content);
    } else if (marker === '+') {
      after.set(newIndex++, content);
    }
  }
}

/**
 * Unwritten indices are gaps between hunks whose content the diff does not
 * carry; they render as empty lines, which the side-by-side re-diff collapses
 * as unchanged anyway.
 */
function joinSparseLines(lines: Map<number, string>): string {
  if (lines.size === 0) return '';

  const size = Math.max(...lines.keys()) + 1;
  const joined = Array.from(
    { length: size },
    (_, index) => lines.get(index) ?? ''
  );

  return joined.join('\n');
}

function resolveFilePath(section: DiffSection): string {
  if (section.newPath !== DEV_NULL) {
    return stripPathPrefix(section.newPath, NEW_PATH_PREFIX);
  }

  return stripPathPrefix(section.oldPath, OLD_PATH_PREFIX);
}

function stripPathPrefix(path: string, prefix: string): string {
  return path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

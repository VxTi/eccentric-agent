import { isNonEmptyString, isNotNil } from '@vxti/typed';
import {
  sideBySideRowsFromChanges,
  type DiffChange,
  type SideBySideDiff,
} from './diff-utils';
import type { FilePath } from './fs';

export interface UnifiedDiffRows {
  /**
   * The path after `b/` in the `+++` header, or — for deletions, whose `+++`
   * header is `/dev/null` — the path after `a/` in the `---` header.
   */
  filePath: FilePath;
  rows: SideBySideDiff[];
  /**
   * Highest 1-based line number each side carries (0 when a side is absent).
   * The renderer reads this as the number-column width; content outside hunks
   * is not part of the diff, so no larger number can ever be shown.
   */
  lineCounts: { previous: number; current: number };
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

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/**
 * Lays the changed regions of `git diff` output out as side-by-side rows,
 * straight from the hunks: the diff already states which lines were removed,
 * added or kept, so no re-diffing of reconstructed file contents is needed.
 * Unchanged stretches between hunks render as a single collapsed row.
 * When `wantedPaths` is given, sections for other paths are skipped before
 * their hunks are parsed.
 */
export function parseUnifiedDiffRows(
  diffText: string,
  wantedPaths?: ReadonlySet<string>
): UnifiedDiffRows[] {
  return splitIntoSections(diffText)
    .map(lines => parseSection(lines, wantedPaths))
    .filter((section): section is DiffSection => isNotNil(section))
    .map(sectionToRows);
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

function parseSection(
  lines: string[],
  wantedPaths?: ReadonlySet<string>
): DiffSection | undefined {
  let oldPath: string | undefined;
  let newPath: string | undefined;
  let currentHunk: DiffHunk | undefined;
  const hunks: DiffHunk[] = [];

  for (const line of lines) {
    const headerMatch = HUNK_HEADER.exec(line);

    if (headerMatch) {
      currentHunk = {
        oldStart: Number(headerMatch[1]),
        newStart: Number(headerMatch[3]),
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
      // Headers precede the hunks, so an unwanted path short-circuits before
      // any hunk is parsed.
      if (isUnwanted(oldPath, newPath, wantedPaths)) return undefined;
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

function sectionToRows(section: DiffSection): UnifiedDiffRows {
  const rows: SideBySideDiff[] = [];
  // One past the last old/new line the previous hunk covered; a hunk starting
  // later skipped unchanged lines, which render as one collapsed row.
  let nextOldLine = 1;
  let nextModifiedLine = 1;

  for (const hunk of section.hunks) {
    if (hunk.oldStart > nextOldLine) rows.push(collapsedRow());

    const built = sideBySideRowsFromChanges(changesFromHunk(hunk), {
      original: hunk.oldStart,
      modified: hunk.newStart,
    });
    rows.push(...built.rows);
    nextOldLine = built.end.original;
    nextModifiedLine = built.end.modified;
  }

  return {
    filePath: resolveFilePath(section),
    rows,
    lineCounts: {
      previous: Math.max(0, nextOldLine - 1),
      current: Math.max(0, nextModifiedLine - 1),
    },
  };
}

const COLLAPSED_ROW: SideBySideDiff = [
  { value: '', collapsed: true },
  { value: '', collapsed: true },
];

function collapsedRow(): SideBySideDiff {
  return [...COLLAPSED_ROW];
}

function changesFromHunk(hunk: DiffHunk): DiffChange[] {
  const runs: { marker: string; lines: string[] }[] = [];

  for (const line of hunk.lines) {
    const marker = line.charAt(0);
    if (!isChangeMarker(marker)) continue;

    const last = runs[runs.length - 1];
    if (last?.marker === marker) {
      last.lines.push(line.slice(1));
      continue;
    }

    runs.push({ marker, lines: [line.slice(1)] });
  }

  return runs.map(run => toChange(run.marker, run.lines));
}

function toChange(marker: string, lines: string[]): DiffChange {
  if (marker === '-') return { lines, removed: true };
  if (marker === '+') return { lines, added: true };
  return { lines };
}

function isUnwanted(
  oldPath: string | undefined,
  newPath: string | undefined,
  wantedPaths: ReadonlySet<string> | undefined
): boolean {
  if (
    !wantedPaths ||
    !isNonEmptyString(oldPath) ||
    !isNonEmptyString(newPath)
  ) {
    return false;
  }

  return !wantedPaths.has(resolveFilePath({ oldPath, newPath }));
}

function isChangeMarker(marker: string): boolean {
  return marker === ' ' || marker === '-' || marker === '+';
}

function resolveFilePath(paths: {
  oldPath: string;
  newPath: string;
}): FilePath {
  if (paths.newPath !== DEV_NULL) {
    return stripPathPrefix(paths.newPath, NEW_PATH_PREFIX);
  }

  return stripPathPrefix(paths.oldPath, OLD_PATH_PREFIX);
}

function stripPathPrefix(path: string, prefix: string): FilePath {
  return (
    path.startsWith(prefix) ? path.slice(prefix.length) : path
  ) as FilePath;
}

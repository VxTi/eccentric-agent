import type { DiffMessagePart } from '../../lib/types/messages';
import { compact, isEmptyArray } from '@vxti/typed';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { useEffect, useState, useTransition } from 'react';
import {
  type SideBySideDiff,
  type UnifiedDiffRows,
  parseUnifiedDiffRows,
  getChangedFiles,
  getTrackedFiles,
  getWorkingTreeDiff,
  makeDiffMessagePart,
  makeDiffMessagePartFromRows,
  type FilePath,
} from '@/utils';
import {
  type AsyncOptional,
  filterOptionalValues,
  type Optional,
  wrapOptional,
  wrapOptionalAsync,
} from '../../lib/optional';
import { DiffSummaryColors } from '../../lib/ui/colors';
import { useAgent } from './use-agent';

const MAX_UNTRACKED_FILE_BYTES = 128 * 1024;

export interface DiffLinesChanged {
  added: number;
  removed: number;
}

export interface GitDiffEntry {
  filePath: FilePath;
  parts: DiffMessagePart[];
  linesChanged: Optional<DiffLinesChanged>;
}

export function useGitDiff(): {
  loading: boolean;
  failed: boolean;
  files: GitDiffEntry[];
} {
  const { agent } = useAgent();

  const [loading, startTransition] = useTransition();
  const [failed, setFailed] = useState(false);
  const [files, setFiles] = useState<GitDiffEntry[]>([]);

  useEffect(() => {
    const controller = new AbortController();

    startTransition(async () => {
      const result = await buildDiffEntries(agent.cwd, controller.signal);

      if (controller.signal.aborted) return;

      setFailed(!result.hasValue());
      setFiles(result.hasValue() ? result.value() : []);
    });

    return () => controller.abort();
  }, [agent.cwd]);

  return { loading, failed, files };
}

export async function buildDiffEntries(
  cwd: string,
  signal: AbortSignal
): AsyncOptional<GitDiffEntry[]> {
  return await wrapOptionalAsync(async () => {
    const filePaths = await getChangedFiles(cwd, signal);
    // Nothing changed in the repo means there is no diff to show.
    if (isEmptyArray(filePaths)) return [];

    const [trackedFiles, diffText] = await Promise.all([
      getTrackedFiles(cwd, filePaths, signal),
      getWorkingTreeDiff(cwd, signal),
    ]);

    const rowsByPath = indexParsedFiles(diffText, trackedFiles);
    const entries = await Promise.all(
      filePaths.map(filePath =>
        buildDiffEntry({
          cwd,
          filePath,
          trackedFilePaths: trackedFiles,
          rowsByPath,
        })
      )
    );

    return filterOptionalValues(entries);
  });
}

function indexParsedFiles(
  diffText: string,
  trackedFilePaths: ReadonlySet<FilePath>
): Map<FilePath, UnifiedDiffRows> {
  return new Map(
    parseUnifiedDiffRows(diffText, trackedFilePaths).map(file => [
      file.filePath,
      file,
    ])
  );
}

interface DiffEntrySource {
  cwd: FilePath;
  filePath: FilePath;
  trackedFilePaths: Set<FilePath>;
  rowsByPath: Map<string, UnifiedDiffRows>;
}

async function buildDiffEntry(
  source: DiffEntrySource
): AsyncOptional<GitDiffEntry> {
  return await wrapOptionalAsync(async () => {
    const part = await buildDiffPart(source);

    if (!part.hasValue()) return;
    const { rows } = part.value();

    if (isEmptyArray(rows)) return;

    return {
      filePath: source.filePath,
      parts: [part.value()],
      linesChanged: getLinesChanged(rows),
    };
  });
}

async function buildDiffPart(
  source: DiffEntrySource
): AsyncOptional<DiffMessagePart> {
  return await wrapOptionalAsync(async () => {
    const parsed = source.rowsByPath.get(source.filePath);

    if (source.trackedFilePaths.has(source.filePath)) {
      if (!parsed) return undefined;
      return makeDiffMessagePartFromRows(
        source.filePath,
        parsed.rows,
        parsed.lineCounts
      );
    }

    return await readUntrackedPart(source.cwd, source.filePath);
  });
}

async function readUntrackedPart(
  cwd: string,
  filePath: string
): AsyncOptional<DiffMessagePart> {
  return await wrapOptionalAsync(async () => {
    const absolutePath = path.resolve(cwd, filePath);

    if ((await stat(absolutePath)).size > MAX_UNTRACKED_FILE_BYTES) {
      return undefined;
    }

    const content = await readFile(absolutePath, 'utf8');
    // Binary content would render as garbage lines.
    if (content.includes('\0')) return undefined;

    return makeDiffMessagePart(filePath, '', content);
  });
  // Yields empty optional if file was deleted after being touched, so there is nothing to show.
}

export function getLinesChanged(
  rows: SideBySideDiff[]
): Optional<DiffLinesChanged> {
  return wrapOptional(() => {
    let added = 0;
    let removed = 0;

    for (const [before, after] of rows) {
      if (before.added || after.added) added++;
      if (before.removed || after.removed) removed++;
    }

    if (added === 0 && removed === 0) return;

    return { added, removed };
  });
}

export function linesChangedToString(linesChanged: DiffLinesChanged): string {
  const { added, removed } = linesChanged;

  return compact([
    added !== 0 && DiffSummaryColors.GIT_DIFF_ADDED(`+ ${added}`),
    removed !== 0 && DiffSummaryColors.GIT_DIFF_REMOVED(`− ${removed}`),
  ]).join(' ');
}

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
  optional,
  type Optional,
  wrapOptional,
  wrapOptionalAsync,
} from '../../lib/optional';
import { DiffSummaryColors } from '../../lib/ui/colors';
import { useAgent } from './use-agent';

const MAX_UNTRACKED_FILE_BYTES = 128 * 1024;

export interface GitDiffEntry {
  filePath: FilePath;
  parts: DiffMessagePart[];
  summary: Optional<string>;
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
      const result = await collectGitDiffEntries(agent.cwd, controller.signal);

      if (controller.signal.aborted) return;

      setFailed(!result.hasValue);
      setFiles(result.hasValue ? result.value() : []);
    });

    return () => controller.abort();
  }, [agent.cwd]);

  return { loading, failed, files };
}

export async function collectGitDiffEntries(
  cwd: string,
  signal: AbortSignal
): Promise<Optional<GitDiffEntry[]>> {
  try {
    const entries = await buildDiffEntries(cwd, signal);
    return optional(entries);
  } catch {
    // Outside a git worktree (or when git fails) there is no source left.
    return optional<GitDiffEntry[]>();
  }
}

async function buildDiffEntries(
  cwd: string,
  signal: AbortSignal
): Promise<GitDiffEntry[]> {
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

  return entries.filter(entry => entry.hasValue).map(opt => opt.value());
}

function indexParsedFiles(
  diffText: string,
  tracked: ReadonlySet<string>
): Map<string, UnifiedDiffRows> {
  return new Map(
    parseUnifiedDiffRows(diffText, tracked).map(file => [file.filePath, file])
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

    if (!part.hasValue) return;
    const { rows } = part.value();

    if (isEmptyArray(rows)) return;

    return {
      filePath: source.filePath,
      parts: [part.value()],
      summary: diffSummary(rows),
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

export function diffSummary(rows: SideBySideDiff[]): Optional<string> {
  return wrapOptional(() => {
    let added = 0;
    let removed = 0;

    for (const [before, after] of rows) {
      if (before.added || after.added) added++;
      if (before.removed || after.removed) removed++;
    }

    const parts = compact([
      added !== 0 && DiffSummaryColors.GIT_DIFF_ADDED(`+ ${added}`),
      removed !== 0 && DiffSummaryColors.GIT_DIFF_REMOVED(`− ${removed}`),
    ]);

    if (isEmptyArray(parts)) return;

    return parts.join(' ');
  });
}

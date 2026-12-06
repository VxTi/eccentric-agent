import type { DiffMessagePart } from '../../lib/types/messages';
import type { SideBySideDiff } from '../../lib/utils/diff-utils';
import { isNotNil } from '@vxti/typed';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { useEffect, useState } from 'react';
import {
  getChangedFiles,
  getTrackedFiles,
  getWorkingTreeDiff,
} from '../../lib/utils/git';
import { optional, type Optional } from '../../lib/optional';
import {
  makeDiffMessagePart,
  makeDiffMessagePartFromRows,
} from '../../lib/utils/message-utils';
import {
  parseUnifiedDiffRows,
  type UnifiedDiffRows,
} from '../../lib/utils/unified-diff';
import { useAgent } from './use-agent';

export interface GitDiffEntry {
  filePath: string;
  parts: DiffMessagePart[];
  summary: Optional<string>;
}

export function useGitDiff(): {
  loading: boolean;
  failed: boolean;
  files: GitDiffEntry[];
} {
  const { agent } = useAgent();
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [files, setFiles] = useState<GitDiffEntry[]>([]);

  useEffect(() => {
    const controller = new AbortController();

    setLoading(true);

    void collectGitDiffEntries(agent.cwd, controller.signal).then(result => {
      if (controller.signal.aborted) return;

      setFailed(!result.hasValue);
      setFiles(result.hasValue ? result.value() : []);
      setLoading(false);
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

const MAX_UNTRACKED_FILE_BYTES = 128 * 1024;

async function buildDiffEntries(
  cwd: string,
  signal: AbortSignal
): Promise<GitDiffEntry[]> {
  const filePaths = await getChangedFiles(cwd, signal);
  // Nothing changed in the repo means there is no diff to show.
  if (filePaths.length === 0) return [];

  const [tracked, diffText] = await Promise.all([
    getTrackedFiles(cwd, filePaths, signal),
    getWorkingTreeDiff(cwd, signal),
  ]);
  const rowsByPath = indexParsedFiles(diffText, tracked);

  const entries = await Promise.all(
    filePaths.map(filePath =>
      buildDiffEntry({
        cwd,
        filePath,
        tracked,
        rowsByPath,
      })
    )
  );

  return entries.filter((entry): entry is GitDiffEntry => isNotNil(entry));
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
  cwd: string;
  filePath: string;
  tracked: Set<string>;
  rowsByPath: Map<string, UnifiedDiffRows>;
}

async function buildDiffEntry(
  source: DiffEntrySource
): Promise<GitDiffEntry | undefined> {
  const part = await buildDiffPart(source);
  if (!part || part.rows.length === 0) return undefined;

  return {
    filePath: source.filePath,
    parts: [part],
    summary: diffSummary(part.rows),
  };
}

async function buildDiffPart(
  source: DiffEntrySource
): Promise<DiffMessagePart | undefined> {
  const parsed = source.rowsByPath.get(source.filePath);

  if (source.tracked.has(source.filePath)) {
    if (!parsed) return undefined;
    return makeDiffMessagePartFromRows(
      source.filePath,
      parsed.rows,
      parsed.lineCounts
    );
  }

  return await readUntrackedPart(source.cwd, source.filePath);
}

async function readUntrackedPart(
  cwd: string,
  filePath: string
): Promise<DiffMessagePart | undefined> {
  const absolutePath = path.resolve(cwd, filePath);

  try {
    if ((await stat(absolutePath)).size > MAX_UNTRACKED_FILE_BYTES) {
      return undefined;
    }

    const content = await readFile(absolutePath, 'utf8');
    // Binary content would render as garbage lines.
    if (content.includes('\0')) return undefined;

    return makeDiffMessagePart(filePath, '', content);
  } catch {
    // The file was deleted after being touched, so there is nothing to show.
    return undefined;
  }
}

export function diffSummary(rows: SideBySideDiff[]): Optional<string> {
  let added = 0;
  let removed = 0;

  for (const [before, after] of rows) {
    if (before.added || after.added) added++;
    if (before.removed || after.removed) removed++;
  }

  if (added === 0 && removed === 0) return optional();

  return optional(`+${added} −${removed}`);
}

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { useEffect, useState } from 'react';
import type { DiffMessagePart } from '../../../lib/types/messages';
import {
  getChangedFiles,
  getTrackedFiles,
  getWorkingTreeDiff,
} from '../../../lib/utils/git';
import { makeDiffMessagePart } from '../../../lib/utils/message-utils';
import {
  parseUnifiedDiff,
  type UnifiedFileDiff,
} from '../../../lib/utils/unified-diff';
import { useAgent } from '../../hooks';

export interface GitDiffEntry {
  filePath: string;
  parts: DiffMessagePart[];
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

      setFailed(result === 'failed');
      setFiles(result === 'failed' ? [] : result);
      setLoading(false);
    });

    return () => controller.abort();
  }, [agent.cwd]);

  return { loading, failed, files };
}

async function collectGitDiffEntries(
  cwd: string,
  signal: AbortSignal
): Promise<GitDiffEntry[] | 'failed'> {
  try {
    return await buildDiffEntries(cwd, signal);
  } catch {
    // Outside a git worktree (or when git fails) there is no source left.
    return 'failed';
  }
}

async function buildDiffEntries(
  cwd: string,
  signal: AbortSignal
): Promise<GitDiffEntry[]> {
  const filePaths = await getChangedFiles(cwd, signal);
  // Nothing changed in the repo means there is no diff to show.
  if (filePaths.length === 0) return [];

  const tracked = await getTrackedFiles(cwd, filePaths, signal);
  const diffText = await getWorkingTreeDiff(cwd, signal);
  const parsedByPath = indexParsedFiles(diffText);

  const entries: GitDiffEntry[] = [];
  for (const filePath of filePaths) {
    const entry = await buildDiffEntry({
      cwd,
      filePath,
      tracked,
      parsedByPath,
    });
    if (entry) entries.push(entry);
  }

  return entries;
}

function indexParsedFiles(diffText: string): Map<string, UnifiedFileDiff> {
  return new Map(parseUnifiedDiff(diffText).map(file => [file.filePath, file]));
}

interface DiffEntrySource {
  cwd: string;
  filePath: string;
  tracked: Set<string>;
  parsedByPath: Map<string, UnifiedFileDiff>;
}

async function buildDiffEntry(
  source: DiffEntrySource
): Promise<GitDiffEntry | undefined> {
  const part = await buildDiffPart(source);
  if (!part || part.rows.length === 0) return undefined;

  return { filePath: source.filePath, parts: [part] };
}

async function buildDiffPart(
  source: DiffEntrySource
): Promise<DiffMessagePart | undefined> {
  const parsed = source.parsedByPath.get(source.filePath);

  if (source.tracked.has(source.filePath)) {
    if (!parsed) return undefined;
    return makeDiffMessagePart(source.filePath, parsed.before, parsed.after);
  }

  return await readUntrackedPart(source.cwd, source.filePath);
}

async function readUntrackedPart(
  cwd: string,
  filePath: string
): Promise<DiffMessagePart | undefined> {
  try {
    const content = await readFile(path.resolve(cwd, filePath), 'utf8');
    // Binary content would render as garbage lines.
    if (content.includes('\0')) return undefined;

    return makeDiffMessagePart(filePath, '', content);
  } catch {
    // The file was deleted after being touched, so there is nothing to show.
    return undefined;
  }
}

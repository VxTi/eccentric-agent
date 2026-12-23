import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fakeFs,
  resetFakeFs,
} from '@eccentric-agent/utils/__testutils__/fake-fs';
import {
  buildDiffEntries,
  getLinesChanged,
  type GitDiffEntry,
} from './use-git-diff';

const gitMocks = vi.hoisted(() => ({
  getChangedFiles: vi.fn(),
  getTrackedFiles: vi.fn(),
  getWorkingTreeDiff: vi.fn(),
  getRepoRoot: vi.fn(),
}));

vi.mock('@eccentric-agent/utils', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ...gitMocks,
}));

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const { fakeNodeFsPromisesModule } =
    await import('@eccentric-agent/utils/__testutils__/fake-fs');
  return fakeNodeFsPromisesModule(actual);
});

const MODIFIED_FILE_DIFF = [
  'diff --git a/sample.ts b/sample.ts',
  'index 1a2b3c4..5d6e7f8 100644',
  '--- a/sample.ts',
  '+++ b/sample.ts',
  '@@ -2,3 +2,3 @@',
  ' two',
  '-three',
  '+THREE',
  ' four',
].join('\n');

const SIGNAL = new AbortController().signal;
const MAX_UNTRACKED_FILE_BYTES = 128 * 1024;

function mockGit(overrides: {
  changed: string[];
  tracked: string[];
  diff: string;
}): void {
  gitMocks.getChangedFiles.mockResolvedValue(overrides.changed);
  gitMocks.getTrackedFiles.mockResolvedValue(new Set(overrides.tracked));
  gitMocks.getWorkingTreeDiff.mockResolvedValue(overrides.diff);
  gitMocks.getRepoRoot.mockResolvedValue('/repo');
}

async function collect(cwd: string): Promise<GitDiffEntry[]> {
  const result = await buildDiffEntries(cwd, SIGNAL);
  if (!result.hasValue()) throw new Error('expected git diff success');
  return result.value();
}

function flushTasks(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0));
}

beforeEach(() => {
  resetFakeFs();
  vi.resetAllMocks();
});

describe('buildDiffEntries', () => {
  it('attaches an added/removed summary to each entry', async () => {
    mockGit({
      changed: ['sample.ts'],
      tracked: ['sample.ts'],
      diff: MODIFIED_FILE_DIFF,
    });

    const entries = await collect('/repo');

    expect(entries).toHaveLength(1);
    expect.assert(entries[0]?.linesChanged.hasValue());
    expect(entries[0]?.linesChanged.value()).toMatchObject({
      added: 1,
      removed: 1,
    });
  });

  it('shows an untracked file exactly at the size limit', async () => {
    mockGit({ changed: ['new.txt'], tracked: [], diff: '' });
    fakeFs.files.set('/repo/new.txt', 'a'.repeat(MAX_UNTRACKED_FILE_BYTES));

    const entries = await collect('/repo');

    expect(entries.map(entry => entry.filePath)).toEqual(['new.txt']);
    expect(entries[0]?.parts[0]?.rows.length).toBeGreaterThan(0);
  });

  it('skips an untracked file larger than the size limit', async () => {
    mockGit({ changed: ['new.txt'], tracked: [], diff: '' });
    fakeFs.files.set('/repo/new.txt', 'a'.repeat(MAX_UNTRACKED_FILE_BYTES + 1));

    const entries = await collect('/repo');

    expect(entries).toEqual([]);
  });

  it('runs the tracked-files query and the working-tree diff concurrently', async () => {
    let resolveTracked: ((files: Set<string>) => void) | undefined;
    gitMocks.getChangedFiles.mockResolvedValue(['sample.ts']);
    gitMocks.getTrackedFiles.mockImplementation(
      () =>
        new Promise<Set<string>>(resolve => {
          resolveTracked = resolve;
        })
    );
    gitMocks.getWorkingTreeDiff.mockResolvedValue(MODIFIED_FILE_DIFF);

    const pending = buildDiffEntries('/repo', SIGNAL);

    try {
      await flushTasks();
      expect(gitMocks.getTrackedFiles).toHaveBeenCalled();
      expect(gitMocks.getWorkingTreeDiff).toHaveBeenCalled();
    } finally {
      resolveTracked?.(new Set(['sample.ts']));
    }

    const result = await pending;
    expect.assert(result.hasValue());
    expect(result.value()).toHaveLength(1);
  });

  it('reads untracked files concurrently and keeps the file order', async () => {
    mockGit({ changed: ['one.txt', 'two.txt'], tracked: [], diff: '' });
    fakeFs.files.set('/repo/one.txt', 'one');
    fakeFs.files.set('/repo/two.txt', 'two');
    let resolveFirstRead: ((content: string) => void) | undefined;
    const firstRead = new Promise<string>(resolve => {
      resolveFirstRead = resolve;
    });
    fakeFs.readFile.mockImplementationOnce(() => firstRead);

    const pending = buildDiffEntries('/repo', SIGNAL);

    try {
      await flushTasks();
      expect(fakeFs.readFile).toHaveBeenCalledWith('/repo/two.txt', 'utf8');
    } finally {
      resolveFirstRead?.('one');
    }

    const result = await pending;
    if (!result.hasValue()) throw new Error('expected git diff success');
    expect(result.value().map(entry => entry.filePath)).toEqual([
      'one.txt',
      'two.txt',
    ]);
  });

  it('resolves untracked files against the repository root, not the cwd', async () => {
    // The app can run with its cwd inside the repo (e.g. `pnpm --filter` from
    // the root), while git reports every path repo-root-relative.
    mockGit({ changed: ['packages/app/new.txt'], tracked: [], diff: '' });
    fakeFs.files.set('/repo/packages/app/new.txt', 'created');

    const entries = await collect('/repo/packages/app');

    expect(entries.map(entry => entry.filePath)).toEqual([
      'packages/app/new.txt',
    ]);
  });
});

describe('diffSummary', () => {
  it('counts added and removed rows', () => {
    const summary = getLinesChanged([
      [
        { value: 'gone', removed: true },
        { value: 'here', added: true },
      ],
      [{ value: 'kept' }, { value: 'kept' }],
    ]);

    expect.assert(summary.hasValue());
    expect(summary.value()).toMatchObject({
      added: 1,
      removed: 1,
    });
  });

  it('has no value when no row changed', () => {
    const summary = getLinesChanged([[{ value: 'same' }, { value: 'same' }]]);

    expect(summary.hasValue()).toBe(false);
  });
});

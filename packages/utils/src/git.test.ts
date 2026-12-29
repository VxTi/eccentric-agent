import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getChangedFiles,
  getCurrentBranch,
  getGitInfo,
  getRepoRoot,
  getTrackedFiles,
  getWorkingTreeDiff,
} from './git';

const { execMock } = vi.hoisted(() => ({ execMock: vi.fn() }));

vi.mock('node:child_process', async importOriginal => {
  const { promisify } = await import('node:util');
  const actual = await importOriginal<typeof import('node:child_process')>();
  const execWithNodePromisify = (
    command: string,
    options?: object
  ): Promise<{ stdout: string; stderr: string }> =>
    new Promise((resolve, reject) => {
      execMock(
        command,
        options,
        (error: Error | null, stdout = '', stderr = '') => {
          if (error !== null) reject(error);
          else resolve({ stdout, stderr });
        }
      );
    });
  Object.defineProperty(execWithNodePromisify, promisify.custom, {
    value: execWithNodePromisify,
    configurable: true,
  });
  return { ...actual, exec: execWithNodePromisify };
});

type ExecCallback = (error: Error | null, stdout?: string) => void;

function respondWith(responses: Record<string, string>): void {
  execMock.mockImplementation(
    (command: string, _opts: unknown, callback: ExecCallback) => {
      const stdout = responses[command];
      if (stdout === undefined) {
        callback(new Error(`unexpected command: ${command}`));
        return;
      }
      callback(null, stdout);
    }
  );
}

function respondWithFailure(error: Error): void {
  execMock.mockImplementation(
    (_command: string, _opts: unknown, callback: ExecCallback) => {
      callback(error);
    }
  );
}

beforeEach(() => {
  execMock.mockReset();
});

describe('getCurrentBranch', () => {
  it('parses the branch name from git output', async () => {
    respondWith({ 'git branch --show-current': 'main\n' });

    await expect(getCurrentBranch('/repo')).resolves.toBe('main');
  });

  it('forwards cwd, timeout and the abort signal to git', async () => {
    respondWith({ 'git branch --show-current': 'main\n' });
    const controller = new AbortController();

    await getCurrentBranch('/repo', controller.signal);

    expect(execMock).toHaveBeenCalledWith(
      'git branch --show-current',
      expect.objectContaining({
        cwd: '/repo',
        timeout: 2000,
        signal: controller.signal,
      }),
      expect.any(Function)
    );
  });

  it('resolves to undefined when git fails', async () => {
    respondWithFailure(new Error('not a git repository'));

    await expect(getCurrentBranch('/repo')).resolves.toBeUndefined();
  });
});

describe('getGitInfo', () => {
  it('collects branch, repo name and ignored paths', async () => {
    respondWith({
      'git branch --show-current': 'feature/x\n',
      'git rev-parse --show-toplevel': '/repo\n',
      'git ls-files --others --ignored --exclude-standard --directory -z':
        'node_modules/\0packages/app/node_modules/\0dist/a.js\0\0',
    });

    const gitInfo = await getGitInfo('/repo', new AbortController().signal);

    expect(gitInfo.currentBranch).toBe('feature/x');
    expect(gitInfo.repoName).toBe('repo');
    expect(gitInfo.ignored).toEqual(
      new Set(['node_modules', 'packages/app/node_modules', 'dist/a.js'])
    );
  });

  it('resolves with missing branch and repo when the run is aborted', async () => {
    respondWithFailure(new DOMException('Aborted', 'AbortError'));

    const gitInfo = await getGitInfo('/repo', AbortSignal.abort());

    expect(gitInfo.currentBranch).toBeUndefined();
    expect(gitInfo.repoName).toBeUndefined();
    expect(gitInfo.ignored).toEqual(new Set());
  });
});

describe('getTrackedFiles', () => {
  // `:(top,literal)` pins the pathspecs to the repository root and treats
  // every path as a literal (never a glob), and `--full-name` makes the
  // output repo-relative, so the query behaves identically no matter which
  // subdirectory of the repo it runs from.
  const lsFilesCommand =
    "git ls-files --full-name -- ':(top,literal)src/a.ts' ':(top,literal)src/b.ts'";

  it('matches repo-root-relative paths regardless of the run directory', async () => {
    respondWith({ [lsFilesCommand]: 'src/a.ts\nsrc/b.ts\nsrc/b.ts\n\n' });

    const result = await getTrackedFiles('/repo/sub', ['src/a.ts', 'src/b.ts']);

    expect(result).toEqual(new Set(['src/a.ts', 'src/b.ts']));
    expect(execMock).toHaveBeenCalledWith(
      lsFilesCommand,
      expect.objectContaining({ cwd: '/repo/sub', timeout: 2000 }),
      expect.any(Function)
    );
  });

  it.each`
    path                    | expectedPathspec
    ${'src/[abc].ts'}       | ${':(top,literal)src/[abc].ts'}
    ${'src/*.md'}           | ${':(top,literal)src/*.md'}
    ${'src/a?b.md'}         | ${':(top,literal)src/a?b.md'}
    ${'src/**/test-[1].md'} | ${':(top,literal)src/**/test-[1].md'}
  `(
    'passes $path as a literal pathspec instead of a glob',
    async ({ path, expectedPathspec }) => {
      const command = `git ls-files --full-name -- '${expectedPathspec}'`;
      respondWith({ [command]: '' });

      await getTrackedFiles('/repo', [path]);

      expect(execMock).toHaveBeenCalledWith(
        command,
        expect.anything(),
        expect.any(Function)
      );
    }
  );

  it('quotes pathspecs so paths with spaces or apostrophes survive the shell', async () => {
    const quoted =
      "git ls-files --full-name -- ':(top,literal)src/my file.ts' ':(top,literal)src/it'\\''s.ts'";
    respondWith({ [quoted]: 'src/my file.ts\n' });

    const result = await getTrackedFiles('/repo', [
      'src/my file.ts',
      "src/it's.ts",
    ]);

    expect(result).toEqual(new Set(['src/my file.ts']));
  });

  it('returns an empty set without calling git for an empty file list', async () => {
    await expect(getTrackedFiles('/repo', [])).resolves.toEqual(new Set());
    expect(execMock).not.toHaveBeenCalled();
  });

  it('rejects when git fails', async () => {
    respondWithFailure(new Error('not a git repository'));

    await expect(getTrackedFiles('/repo', ['src/a.ts'])).rejects.toThrow(
      'not a git repository'
    );
  });
});

describe('getRepoRoot', () => {
  it('returns the trimmed repository root for a subdirectory cwd', async () => {
    respondWith({ 'git rev-parse --show-toplevel': '/repo\n' });

    await expect(getRepoRoot('/repo/sub')).resolves.toBe('/repo');
    expect(execMock).toHaveBeenCalledWith(
      'git rev-parse --show-toplevel',
      expect.objectContaining({ cwd: '/repo/sub' }),
      expect.any(Function)
    );
  });

  it('rejects when git fails', async () => {
    respondWithFailure(new Error('not a git repository'));

    await expect(getRepoRoot('/repo')).rejects.toThrow('not a git repository');
  });
});

describe('getWorkingTreeDiff', () => {
  it('returns the raw working-tree diff for the whole repository', async () => {
    const diff = 'diff --git a/src/a.ts b/src/a.ts\nindex 0000000..1111111\n';
    respondWith({ 'git diff HEAD --no-color --no-ext-diff': diff });

    await expect(getWorkingTreeDiff('/repo')).resolves.toBe(diff);
    expect(execMock).toHaveBeenCalledWith(
      'git diff HEAD --no-color --no-ext-diff',
      expect.objectContaining({
        cwd: '/repo',
        timeout: 10000,
        maxBuffer: 16 * 1024 * 1024,
      }),
      expect.any(Function)
    );
  });

  it('rejects when git fails', async () => {
    respondWithFailure(new Error('not a git repository'));

    await expect(getWorkingTreeDiff('/repo')).rejects.toThrow(
      'not a git repository'
    );
  });
});

describe('getChangedFiles', () => {
  const diffCommand = 'git diff HEAD --name-only --no-color';
  const untrackedCommand =
    'git ls-files --others --exclude-standard --full-name';

  it('returns tracked-changed files followed by untracked files', async () => {
    respondWith({
      [diffCommand]: 'src/a.ts\nsrc/b.ts\n',
      [untrackedCommand]: 'src/c.ts\n',
    });

    await expect(getChangedFiles('/repo')).resolves.toEqual([
      'src/a.ts',
      'src/b.ts',
      'src/c.ts',
    ]);
  });

  it('dedupes paths returned by both commands, keeping the first order', async () => {
    respondWith({
      [diffCommand]: 'src/a.ts\nsrc/b.ts\n',
      [untrackedCommand]: 'src/b.ts\nsrc/c.ts\n',
    });

    await expect(getChangedFiles('/repo')).resolves.toEqual([
      'src/a.ts',
      'src/b.ts',
      'src/c.ts',
    ]);
  });

  it('returns an empty list for empty outputs', async () => {
    respondWith({ [diffCommand]: '\n', [untrackedCommand]: '' });

    await expect(getChangedFiles('/repo')).resolves.toEqual([]);
  });

  it('trims and skips empty lines', async () => {
    respondWith({
      [diffCommand]: 'src/a.ts\n\n  src/b.ts  \n',
      [untrackedCommand]: '\nsrc/c.ts\n',
    });

    await expect(getChangedFiles('/repo')).resolves.toEqual([
      'src/a.ts',
      'src/b.ts',
      'src/c.ts',
    ]);
  });

  it('forwards cwd, timeout and the abort signal to both git commands', async () => {
    respondWith({ [diffCommand]: '', [untrackedCommand]: '' });
    const controller = new AbortController();

    await getChangedFiles('/repo', controller.signal);

    expect(execMock).toHaveBeenCalledTimes(2);
    expect(execMock).toHaveBeenCalledWith(
      diffCommand,
      expect.objectContaining({
        cwd: '/repo',
        timeout: 10000,
        maxBuffer: 16 * 1024 * 1024,
        signal: controller.signal,
      }),
      expect.any(Function)
    );
    expect(execMock).toHaveBeenCalledWith(
      untrackedCommand,
      expect.objectContaining({
        cwd: '/repo',
        timeout: 10000,
        maxBuffer: 16 * 1024 * 1024,
        signal: controller.signal,
      }),
      expect.any(Function)
    );
  });

  it('rejects when either git command fails', async () => {
    respondWith({ [diffCommand]: 'src/a.ts\n' });

    await expect(getChangedFiles('/repo')).rejects.toThrow(
      'unexpected command: git ls-files --others --exclude-standard --full-name'
    );

    respondWithFailure(new Error('not a git repository'));

    await expect(getChangedFiles('/repo')).rejects.toThrow(
      'not a git repository'
    );
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getCurrentBranch, getGitInfo } from './git';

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
      'git check-ignore *': 'node_modules\ndist\n',
    });

    const gitInfo = await getGitInfo('/repo', new AbortController().signal);

    expect(gitInfo.currentBranch).toBe('feature/x');
    expect(gitInfo.repoName).toBe('repo');
    expect(gitInfo.ignored).toEqual(new Set(['node_modules', 'dist']));
  });

  it('resolves with missing branch and repo when the run is aborted', async () => {
    respondWithFailure(new DOMException('Aborted', 'AbortError'));

    const gitInfo = await getGitInfo('/repo', AbortSignal.abort());

    expect(gitInfo.currentBranch).toBeUndefined();
    expect(gitInfo.repoName).toBeUndefined();
    expect(gitInfo.ignored).toEqual(new Set());
  });
});

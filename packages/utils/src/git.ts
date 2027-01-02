import {
  isNonEmptyString,
  type NonEmptyString,
  type Nullable,
  toNonEmptyString,
} from '@vxti/typed';
import { exec } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { type FilePath } from './fs';

const execute = promisify(exec);

// Diffing a large working tree can take seconds; the 2s default would kill a
// healthy `git diff` with SIGTERM before it produces any output.
const GIT_COMMAND_TIMEOUT_MS = 10_000;

export interface GitInfo {
  currentBranch?: Nullable<NonEmptyString>;
  repoName?: Nullable<NonEmptyString>;
  ignored: Set<string>; // Serialized as an array for Redux safety
}

// Inferred (not `ExecOptions`) so promisify picks the `stdout: string` overload.
function execOpts(cwd: string, signal?: AbortSignal, timeoutMs = 2000) {
  return {
    cwd,
    timeout: timeoutMs,
    // A large working-tree diff must not exceed Node's exec output cap (default 1 MB).
    maxBuffer: 16 * 1024 * 1024,
    signal,
  };
}

export async function getCurrentBranch(
  cwd: FilePath,
  signal?: AbortSignal
): Promise<Nullable<NonEmptyString>> {
  return await execute('git branch --show-current', execOpts(cwd, signal))
    .then(res => toNonEmptyString(res.stdout.trim()))
    .catch(() => undefined);
}

export async function getGitInfo(
  cwd: FilePath,
  signal?: AbortSignal
): Promise<GitInfo> {
  const [currentBranch, repoName, gitIgnored] = await Promise.all([
    getCurrentBranch(cwd, signal),
    execute('git rev-parse --show-toplevel', execOpts(cwd, signal))
      .then(res => toNonEmptyString(path.basename(res.stdout.trim())))
      .catch(() => undefined),

    execute(
      'git ls-files --others --ignored --exclude-standard --directory -z',
      execOpts(cwd, signal)
    )
      .then(
        res =>
          new Set(
            res.stdout
              .split('\u0000')
              .map(line => line.trim())
              .filter(line => isNonEmptyString(line, true))
              .map(entry =>
                // `--directory` marks ignored directories with a trailing
                // slash; `fs.promises.glob` `exclude` matches bare directory
                // paths, so strip exactly one.
                entry.endsWith('/') ? entry.slice(0, -1) : entry
              )
          )
      )
      // `git ls-files` exits non-zero outside a git repo; treat as
      // "nothing to exclude".
      .catch(() => new Set<string>()),
  ]);

  return {
    currentBranch,
    repoName,
    ignored: gitIgnored,
  };
}

export async function getTrackedFiles(
  cwd: FilePath,
  filePaths: FilePath[],
  signal?: AbortSignal
): Promise<Set<FilePath>> {
  if (filePaths.length === 0) return new Set();

  // `:(top,literal)` pins the pathspecs to the repository root and treats
  // every path as a literal instead of a glob, and `--full-name` makes the
  // output repo-relative, so the query behaves identically no matter which
  // subdirectory of the repo it runs from.
  const pathspecs = filePaths.map(
    path => `'${`:(top,literal)${path}`.replaceAll("'", "'\\''")}'`
  );
  const res = await execute(
    `git ls-files --full-name -- ${pathspecs.join(' ')}`,
    execOpts(cwd, signal)
  );

  return new Set(
    res.stdout
      .split('\n')
      .map(line => line.trim())
      .filter((line): line is FilePath => isNonEmptyString(line, true))
  );
}

/** The absolute path of the repository `cwd` belongs to. */
export async function getRepoRoot(
  cwd: FilePath,
  signal?: AbortSignal
): Promise<FilePath> {
  const res = await execute(
    'git rev-parse --show-toplevel',
    execOpts(cwd, signal)
  );

  return res.stdout.trim() as FilePath;
}

export async function getWorkingTreeDiff(
  cwd: string,
  signal?: AbortSignal
): Promise<string> {
  const res = await execute(
    'git diff HEAD --no-color --no-ext-diff',
    execOpts(cwd, signal, GIT_COMMAND_TIMEOUT_MS)
  );

  return res.stdout;
}

export async function getChangedFiles(
  cwd: FilePath,
  signal?: AbortSignal
): Promise<FilePath[]> {
  const [trackedDiff, untrackedFiles] = await Promise.all([
    execute(
      'git diff HEAD --name-only --no-color',
      execOpts(cwd, signal, GIT_COMMAND_TIMEOUT_MS)
    ),
    execute(
      'git ls-files --others --exclude-standard --full-name',
      execOpts(cwd, signal, GIT_COMMAND_TIMEOUT_MS)
    ),
  ]);

  const changedFiles: FilePath[] = [];
  for (const stdout of [trackedDiff.stdout, untrackedFiles.stdout]) {
    for (const line of stdout.split('\n')) {
      const file = line.trim() as FilePath;
      if (isNonEmptyString(file, true) && !changedFiles.includes(file)) {
        changedFiles.push(file);
      }
    }
  }

  return changedFiles;
}

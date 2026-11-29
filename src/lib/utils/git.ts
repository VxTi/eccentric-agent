import {
  isNonEmptyString,
  type NonEmptyString,
  type Nullable,
  toNonEmptyString,
} from '@vxti/typed';
import { exec } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(exec);

export interface GitInfo {
  currentBranch?: Nullable<NonEmptyString>;
  repoName?: Nullable<NonEmptyString>;
  ignored: Set<string>; // Serialized as an array for Redux safety
}

export async function getCurrentBranch(
  cwd: string
): Promise<Nullable<NonEmptyString>> {
  const execOpts = { cwd, timeout: 2000 };
  return await execute('git branch --show-current', execOpts)
    .then(res => toNonEmptyString(res.stdout.trim()))
    .catch(() => undefined);
}

export async function getGitInfo(cwd: string): Promise<GitInfo> {
  const execOpts = { cwd, timeout: 2000 };

  const [currentBranch, repoName, gitIgnored] = await Promise.all([
    getCurrentBranch(cwd),
    execute('git rev-parse --show-toplevel', execOpts)
      .then(res => toNonEmptyString(path.basename(res.stdout.trim())))
      .catch(() => undefined),

    execute('git check-ignore *', execOpts)
      .then(
        res =>
          new Set(
            res.stdout
              .split('\n')
              .map(line => line.trim())
              .filter(line => isNonEmptyString(line, true))
          )
      )
      // `git check-ignore` exits non-zero when nothing is ignored or the
      // directory is not a git repo; treat both as "nothing to exclude".
      .catch(() => new Set<string>()),
  ]);

  return {
    currentBranch,
    repoName,
    ignored: gitIgnored,
  };
}

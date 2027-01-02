import { compact, isEmptyArray, isNotNil, type Nullable } from '@vxti/typed';
import { existsSync } from 'node:fs';
import { access } from 'node:fs/promises';
import { homedir } from 'node:os';
import type nodeUrl from 'node:url';
import path from 'node:path';

export const ABSOLUTE_PATH_TAG = Symbol('absolute-path');
export type FilePath = string & {
  readonly [ABSOLUTE_PATH_TAG]: unique symbol;
};

declare module 'node:path' {
  function resolve(...paths: string[]): FilePath;
  function join(...paths: string[]): FilePath;
  function dirname(path: string): FilePath;
  function isAbsolute(path: string): path is FilePath;
}

declare module 'node:url' {
  function fileURLToPath(
    url: string | nodeUrl.URL,
    options?: nodeUrl.FileUrlToPathOptions
  ): FilePath;
}

declare module 'node:os' {
  function homedir(): FilePath;
}

export function isExistingFilePath(
  filePath: Nullable<string>
): filePath is FilePath {
  return isNotNil(filePath) && existsSync(filePath);
}

export async function existsAsync(path: FilePath): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export function getProjectRoot(): FilePath {
  return (process.env.ECA_CWD ?? process.env.CWD ?? process.cwd()) as FilePath;
}

const HOME_MARKER = '~';
const PROJECT_MARKER = '<project>';

export function abbreviatePath(
  filePath: FilePath,
  projectRoot: FilePath
): string {
  return (
    replaceBase(filePath, projectRoot, PROJECT_MARKER) ??
    replaceBase(filePath, homedir(), HOME_MARKER) ??
    filePath
  );
}

function replaceBase(
  filePath: string,
  base: string,
  marker: string
): string | undefined {
  const resolvedBase = path.resolve(base);
  if (filePath === resolvedBase) return marker;
  if (!filePath.startsWith(resolvedBase + path.sep)) return undefined;
  return marker + filePath.slice(resolvedBase.length);
}

// Not re-entrant: nesting a lock on a path still held by an outer lock on the
// same call stack deadlocks. Nested acquisitions must use disjoint path sets.
export class FileMutex {
  private readonly queueTails = new Map<FilePath, Promise<void>>();

  public async lockFiles<T>(
    paths: FilePath[],
    run: () => Promise<T>
  ): Promise<T> {
    if (isEmptyArray(paths)) {
      return run();
    }

    const resolvedPaths: FilePath[] = [
      ...new Set(paths.map(filePath => path.resolve(filePath))),
    ];
    const free = Promise.all(
      compact(resolvedPaths.map(key => this.queueTails.get(key)))
    );

    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    resolvedPaths.forEach(filePath => this.queueTails.set(filePath, held));

    try {
      await free;
      return await run();
    } finally {
      release();
      resolvedPaths.forEach(key => {
        if (this.queueTails.get(key) === held) {
          this.queueTails.delete(key);
        }
      });
    }
  }
}

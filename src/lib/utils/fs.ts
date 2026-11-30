import { compact, isEmptyArray } from '@vxti/typed';
import { access } from 'node:fs/promises';
import { resolve } from 'node:path';

export type FilePath = string & {};

export async function existsAsync(path: FilePath): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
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
      ...new Set(paths.map(filePath => resolve(filePath))),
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

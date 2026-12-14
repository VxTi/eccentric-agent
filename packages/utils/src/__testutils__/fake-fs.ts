import type * as NodeFs from 'node:fs';
import type * as NodeFsPromises from 'node:fs/promises';
import { vi } from 'vitest';

const files = new Map<string, string>();
const directories = new Set<string>();
const mutationTimestamps = new Map<string, number>();
let mutationCounter = 0;

interface FakeDirent {
  name: string;
  parentPath: string;
  isFile(): boolean;
  isDirectory(): boolean;
}

function enoent(filePath: string): Error & { code: string } {
  const error = new Error(
    `ENOENT: no such file or directory, open '${filePath}'`
  ) as Error & { code: string };
  error.code = 'ENOENT';
  return error;
}

function fakeDirent(nodePath: string): FakeDirent {
  const isFile = files.has(nodePath);
  const lastSlash = nodePath.lastIndexOf('/');
  return {
    name: nodePath.slice(lastSlash + 1),
    parentPath: lastSlash < 0 ? '/' : nodePath.slice(0, lastSlash),
    isFile: () => isFile,
    isDirectory: () => !isFile,
  };
}

export const fakeFs = {
  files,
  directories,
  existsSync: vi.fn(
    (filePath: string) => files.has(filePath) || directories.has(filePath)
  ),
  glob: vi.fn<() => Iterable<string>>().mockReturnValue([]),
  readFileSync: vi.fn((filePath: string): string => {
    const content = files.get(filePath);
    if (content === undefined) throw enoent(filePath);
    return content;
  }),
  access: vi.fn((filePath: string) =>
    files.has(filePath) || directories.has(filePath)
      ? Promise.resolve()
      : Promise.reject(enoent(filePath))
  ),
  stat: vi.fn((filePath: string) => {
    const content = files.get(filePath);
    if (content !== undefined) {
      return Promise.resolve({
        mtimeMs: mutationTimestamps.get(filePath) ?? 0,
        size: Buffer.byteLength(content),
        isFile: () => true,
        isDirectory: () => false,
      });
    }
    if (directories.has(filePath)) {
      return Promise.resolve({
        mtimeMs: 0,
        size: 0,
        isFile: () => false,
        isDirectory: () => true,
      });
    }
    throw enoent(filePath);
  }),
  readdir: vi.fn(
    (
      dirPath: string,
      options?: { withFileTypes?: boolean; recursive?: boolean }
    ) => {
      const withFileTypes = options?.withFileTypes ?? false;
      const recursive = options?.recursive ?? false;
      const prefix = dirPath.endsWith('/') ? dirPath : `${dirPath}/`;
      const nodes = new Set<string>([...directories, ...files.keys()]);
      for (const nodePath of [...nodes]) {
        if (!nodePath.startsWith(prefix)) continue;
        let parent = nodePath.slice(0, nodePath.lastIndexOf('/'));
        while (parent.startsWith(prefix)) {
          nodes.add(parent);
          parent = parent.slice(0, parent.lastIndexOf('/'));
        }
      }
      const entries = [...nodes]
        .filter(nodePath => {
          if (nodePath === dirPath || !nodePath.startsWith(prefix)) {
            return false;
          }
          const relative = nodePath.slice(prefix.length);
          return recursive || !relative.includes('/');
        })
        .map(fakeDirent)
        .sort((a, b) => a.name.localeCompare(b.name));
      return withFileTypes ? entries : entries.map(entry => entry.name);
    }
  ),
  readdirSync: vi.fn((dirPath: string) => fakeFs.readdir(dirPath)),
  writeFileSync: vi.fn((filePath: string, content: string) => {
    files.set(filePath, content);
    mutationTimestamps.set(filePath, ++mutationCounter);
  }),
  mkdir: vi.fn((dirPath: string) => {
    directories.add(dirPath);
    return Promise.resolve();
  }),
  readFile: vi.fn((filePath: string) => {
    const content = files.get(filePath);
    if (content === undefined) throw enoent(filePath);
    return Promise.resolve(content);
  }),
  writeFile: vi.fn((filePath: string, content: string) => {
    files.set(filePath, content);
    mutationTimestamps.set(filePath, ++mutationCounter);
    return Promise.resolve();
  }),
};

export function resetFakeFs(): void {
  files.clear();
  directories.clear();
  mutationTimestamps.clear();
}

export function fakeNodeFsModule(actual: typeof NodeFs): unknown {
  return {
    ...actual,
    existsSync: fakeFs.existsSync,
    readFileSync: fakeFs.readFileSync,
    writeFileSync: fakeFs.writeFileSync,
    readdirSync: fakeFs.readdirSync,
    default: {
      ...actual,
      existsSync: fakeFs.existsSync,
      readFileSync: fakeFs.readFileSync,
      writeFileSync: fakeFs.writeFileSync,
      readdirSync: fakeFs.readdirSync,
      promises: { ...actual.promises, glob: fakeFs.glob },
    },
  };
}

export function fakeNodeFsPromisesModule(
  actual: typeof NodeFsPromises
): Record<string, unknown> {
  const overrides = {
    access: fakeFs.access,
    mkdir: fakeFs.mkdir,
    readdir: fakeFs.readdir,
    readFile: fakeFs.readFile,
    stat: fakeFs.stat,
    writeFile: fakeFs.writeFile,
  };
  return { ...actual, ...overrides, default: { ...actual, ...overrides } };
}

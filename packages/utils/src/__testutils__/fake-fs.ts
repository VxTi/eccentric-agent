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

function parentDirectory(filePath: string): string {
  const lastSlash = filePath.lastIndexOf('/');
  if (lastSlash < 0) return '/';
  const parent = filePath.slice(0, lastSlash);
  return parent.length === 0 ? '/' : parent;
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

function existsSyncImpl(filePath: string): boolean {
  return files.has(filePath) || directories.has(filePath);
}

function readFileSyncImpl(filePath: string): string {
  const content = files.get(filePath);
  if (content === undefined) throw enoent(filePath);
  return content;
}

function accessImpl(filePath: string): Promise<void> {
  return existsSyncImpl(filePath)
    ? Promise.resolve()
    : Promise.reject(enoent(filePath));
}

function statImpl(filePath: string): Promise<{
  mtimeMs: number;
  size: number;
  isFile(): boolean;
  isDirectory(): boolean;
}> {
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
}

function readdirImpl(
  dirPath: string,
  options?: { withFileTypes?: boolean; recursive?: boolean }
): string[] | FakeDirent[] {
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

function readdirSyncImpl(dirPath: string): string[] | FakeDirent[] {
  return fakeFs.readdir(dirPath);
}

function writeFileSyncImpl(filePath: string, content: string): void {
  files.set(filePath, content);
  mutationTimestamps.set(filePath, ++mutationCounter);
}

function appendFileSyncImpl(filePath: string, content: string): void {
  if (!directories.has(parentDirectory(filePath))) throw enoent(filePath);
  files.set(filePath, (files.get(filePath) ?? '') + content);
  mutationTimestamps.set(filePath, ++mutationCounter);
}

function mkdirSyncImpl(
  dirPath: string,
  options?: { recursive?: boolean }
): void {
  const parts = dirPath.split('/').filter(part => part.length > 0);
  // Snapshot so segments created by this same call cannot satisfy the
  // parent-existence check of later segments, matching real fs behavior.
  const existingDirectories = new Set(directories);
  let prefix = '';
  for (const part of parts) {
    const requiresExistingParent =
      options?.recursive !== true && prefix.length > 0;
    if (requiresExistingParent && !existingDirectories.has(prefix)) {
      throw enoent(dirPath);
    }
    prefix += `/${part}`;
    directories.add(prefix);
  }
}

function mkdirImpl(dirPath: string): Promise<void> {
  directories.add(dirPath);
  return Promise.resolve();
}

function readFileImpl(filePath: string): Promise<string> {
  const content = files.get(filePath);
  if (content === undefined) throw enoent(filePath);
  return Promise.resolve(content);
}

function writeFileImpl(filePath: string, content: string): Promise<void> {
  writeFileSyncImpl(filePath, content);
  return Promise.resolve();
}

export const fakeFs = {
  files,
  directories,
  existsSync: vi.fn(existsSyncImpl),
  glob: vi.fn<() => Iterable<string>>().mockReturnValue([]),
  readFileSync: vi.fn(readFileSyncImpl),
  access: vi.fn(accessImpl),
  stat: vi.fn(statImpl),
  readdir: vi.fn(readdirImpl),
  readdirSync: vi.fn(readdirSyncImpl),
  writeFileSync: vi.fn(writeFileSyncImpl),
  appendFileSync: vi.fn(appendFileSyncImpl),
  mkdirSync: vi.fn(mkdirSyncImpl),
  mkdir: vi.fn(mkdirImpl),
  readFile: vi.fn(readFileImpl),
  writeFile: vi.fn(writeFileImpl),
};

export function resetFakeFs(): void {
  files.clear();
  directories.clear();
  mutationTimestamps.clear();
  restoreDefaultImplementations();
}

function restoreDefaultImplementations(): void {
  fakeFs.existsSync.mockImplementation(existsSyncImpl);
  fakeFs.glob.mockReset().mockReturnValue([]);
  fakeFs.readFileSync.mockImplementation(readFileSyncImpl);
  fakeFs.access.mockImplementation(accessImpl);
  fakeFs.stat.mockImplementation(statImpl);
  fakeFs.readdir.mockImplementation(readdirImpl);
  fakeFs.readdirSync.mockImplementation(readdirSyncImpl);
  fakeFs.writeFileSync.mockImplementation(writeFileSyncImpl);
  fakeFs.appendFileSync.mockImplementation(appendFileSyncImpl);
  fakeFs.mkdirSync.mockImplementation(mkdirSyncImpl);
  fakeFs.mkdir.mockImplementation(mkdirImpl);
  fakeFs.readFile.mockImplementation(readFileImpl);
  fakeFs.writeFile.mockImplementation(writeFileImpl);
}

export function fakeNodeFsModule(actual: typeof NodeFs): unknown {
  return {
    ...actual,
    existsSync: fakeFs.existsSync,
    readFileSync: fakeFs.readFileSync,
    writeFileSync: fakeFs.writeFileSync,
    appendFileSync: fakeFs.appendFileSync,
    mkdirSync: fakeFs.mkdirSync,
    readdirSync: fakeFs.readdirSync,
    default: {
      ...actual,
      existsSync: fakeFs.existsSync,
      readFileSync: fakeFs.readFileSync,
      writeFileSync: fakeFs.writeFileSync,
      appendFileSync: fakeFs.appendFileSync,
      mkdirSync: fakeFs.mkdirSync,
      readdirSync: fakeFs.readdirSync,
      promises: {
        ...actual.promises,
        glob: fakeFs.glob,
        readdir: fakeFs.readdir,
      },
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

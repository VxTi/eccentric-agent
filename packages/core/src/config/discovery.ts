import type { FilePath } from '@eccentric-agent/utils';
import { isNil } from '@vxti/typed';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ConfigScope } from './types';

const DEFAULT_CONFIG_ROOT_DIRNAME = '.agents';

export const MEMORY_FILE_NAME = 'MEMORY.md';
export const LSP_FILE_NAME = 'lsp.json';

const ROOT_DIR_NAMES = [DEFAULT_CONFIG_ROOT_DIRNAME, '.claude'];

export type ScopedConfigPaths = Partial<Record<ConfigScope, FilePath>>;

export function getMcpFilePaths(cwd: FilePath): ScopedConfigPaths {
  return scopedConfigEntry(cwd, 'mcp.json');
}

export function getSkillsRootDirPaths(cwd: FilePath): ScopedConfigPaths {
  return scopedConfigEntry(cwd, 'skills');
}

export function getMemoryFilePaths(cwd: FilePath): ScopedConfigPaths {
  return scopedConfigEntry(cwd, MEMORY_FILE_NAME);
}

export function getLspFilePaths(cwd: FilePath): ScopedConfigPaths {
  return scopedConfigEntry(cwd, LSP_FILE_NAME);
}

// The load paths above only resolve entries that already exist; the save path
// bootstraps a config root when none exists yet so the first save has a home.
export function getMemorySaveFilePath(
  cwd: FilePath,
  scope: ConfigScope = ConfigScope.PROJECT
): FilePath {
  const basePath = scope === ConfigScope.PROJECT ? cwd : os.homedir();
  const rootDir =
    resolveConfigRootDir(basePath) ??
    path.join(basePath, DEFAULT_CONFIG_ROOT_DIRNAME);
  return path.join(rootDir, MEMORY_FILE_NAME);
}

function scopedConfigEntry(
  cwd: FilePath,
  entryName: string
): ScopedConfigPaths {
  const scopedEntry = (basePath: FilePath): FilePath | undefined => {
    const rootDir = resolveConfigRootDir(basePath);
    if (isNil(rootDir)) return;

    const entryPath = path.join(rootDir, entryName);
    return existsSync(entryPath) ? entryPath : undefined;
  };

  return { user: scopedEntry(os.homedir()), project: scopedEntry(cwd) };
}

function resolveConfigRootDir(basePath: string): FilePath | undefined {
  return ROOT_DIR_NAMES.map(name => path.join(basePath, name)).find(existsSync);
}

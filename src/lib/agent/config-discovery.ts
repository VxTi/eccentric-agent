import { isNil, isNotNil, type Nullable } from '@vxti/typed';
import { first } from 'lodash-es';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let configBaseDir: string | undefined;

const DEFAULT_CONFIG_ROOT_DIR = '.agents';
const ROOT_DIR_NAMES = [DEFAULT_CONFIG_ROOT_DIR, '.claude'];

function resolveConfigFilePath(
  cwd: string,
  configFileName: string
): string | undefined {
  const baseDir = getConfigBaseDir(cwd);
  if (isNil(baseDir)) return;

  const filePath = path.join(baseDir, configFileName);

  if (!existsSync(filePath)) return;

  return filePath;
}

export function getMcpFilePath(cwd: string): string | undefined {
  return resolveConfigFilePath(cwd, 'mcp.json');
}

export function getSkillsRootDirPath(cwd: string): string | undefined {
  return resolveConfigFilePath(cwd, 'skills');
}

export function getMemoryFilePath(cwd: string): string | undefined {
  return resolveConfigFilePath(cwd, 'MEMORY.md');
}

// `getMemoryFilePath` only resolves files that already exist; the save path
// bootstraps a config root when none exists yet so the first save has a home.
export function getMemorySaveFilePath(cwd: string): string {
  const baseDir = getConfigBaseDir(cwd) ?? getFallbackConfigRootPath(cwd);
  return path.join(baseDir, 'MEMORY.md');
}

function getFallbackConfigRootPath(cwd: string): string {
  return path.join(cwd, DEFAULT_CONFIG_ROOT_DIR);
}

export function getConfigBaseDir(cwd: string): Nullable<string> {
  if (isNotNil(configBaseDir)) return configBaseDir;

  const basePaths = [cwd, os.homedir()];
  configBaseDir = first(
    basePaths
      .flatMap(basePath =>
        ROOT_DIR_NAMES.map(rootDirname => path.join(basePath, rootDirname))
      )
      .filter(candidate => existsSync(candidate))
  );

  return configBaseDir;
}

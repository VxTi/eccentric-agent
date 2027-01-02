import type {
  DisabledLspConfig,
  DiscoveredLspServers,
  LspInitFailure,
  LspServer,
  LspServerName,
} from './types';
import {
  type FilePath,
  getErrorMessage,
  isExistingFilePath,
} from '@eccentric-agent/utils';
import { entries, isNil, isNotNil, type Nullable } from '@vxti/typed';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { getLspFilePaths, type ScopedConfigPaths } from '../config/discovery';
import {
  disabledServerConfigSchema,
  lspConfigSchema,
  lspServerConfigSchema,
} from './models';

interface ScopedServerConfig {
  value: unknown;
  sourcePath: FilePath;
}

interface ScopedFileConfig {
  filePath: FilePath;
  servers: Record<string, unknown>;
  error?: Error;
}

export async function discoverLspServers(
  cwd: FilePath
): Promise<DiscoveredLspServers> {
  const files = await readLspConfigFiles(getLspFilePaths(cwd));

  const failures: LspInitFailure[] = [];
  const disabled: DisabledLspConfig[] = [];
  const merged: Record<LspServerName, ScopedServerConfig> = {};

  files.forEach(file => {
    if (isNotNil(file.error)) {
      // A broken file is reported under its own path since the server names
      // inside it cannot be trusted.
      failures.push({
        name: file.filePath,
        reason: getErrorMessage(file.error),
        sourcePath: file.filePath,
      });
      return;
    }
    Object.entries(file.servers).forEach(([name, value]) => {
      merged[name] = { value, sourcePath: file.filePath };
    });
  });

  const servers: Map<LspServerName, LspServer> = new Map();

  entries(merged).forEach(([name, { value, sourcePath }]) => {
    // Disabled servers are skipped before validation so an invalid entry
    // the user turned off cannot fail the whole file.
    if (isExplicitlyDisabled(value)) {
      disabled.push({ name, sourcePath });
      return;
    }
    const config = parseServerConfig(name, value, sourcePath, failures);
    if (isNil(config)) return;

    servers.set(name, config);
  });

  return { servers, failures, disabled };
}

// User-level config first, project-level last, so a server name defined in
// both levels resolves to the project definition.
async function readLspConfigFiles(
  paths: ScopedConfigPaths
): Promise<ScopedFileConfig[]> {
  const filePaths = [paths.user, paths.project].filter(isExistingFilePath);
  if (filePaths.length === 0) return [];

  return Promise.all(filePaths.map(readLspConfigFile));
}

async function readLspConfigFile(
  filePath: FilePath
): Promise<ScopedFileConfig> {
  try {
    const content = await readFile(filePath, 'utf8');
    const json: unknown = JSON.parse(content);
    const parsed = lspConfigSchema.safeParse(json);

    if (!parsed.success) {
      return { filePath, servers: {}, error: parsed.error };
    }

    return { filePath, servers: parsed.data.languageServers ?? {} };
  } catch (err) {
    return {
      filePath,
      servers: {},
      error: err instanceof Error ? err : new Error(String(err)),
    };
  }
}

function parseServerConfig(
  name: string,
  value: unknown,
  sourcePath: string,
  failures: LspInitFailure[]
): Nullable<LspServer> {
  const parsed = lspServerConfigSchema.safeParse(value);
  if (!parsed.success) {
    failures.push({ name, reason: parsed.error.message, sourcePath });
    return undefined;
  }

  return {
    name,
    command: parsed.data.command,
    args: parsed.data.args ?? [],
    sourcePath,
  };
}

function isExplicitlyDisabled(value: unknown): boolean {
  return disabledServerConfigSchema.validate(value);
}

export function resolveCommandPath(
  command: string,
  cwd: FilePath
): string | undefined {
  if (path.isAbsolute(command)) {
    return existsSync(command) ? command : undefined;
  }

  const binDir = path.join('node_modules', '.bin');
  let dir = path.resolve(cwd);
  for (;;) {
    const candidate = path.join(dir, binDir, command);
    if (existsSync(candidate)) return candidate;

    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  return searchPathEnv(command);
}

function searchPathEnv(command: string): string | undefined {
  const directories = (process.env.PATH ?? '')
    .split(path.delimiter)
    .filter(directory => directory.length > 0);

  return directories
    .map(directory => path.join(directory, command))
    .find(existsSync);
}

export function isServerAvailable(
  definition: LspServer,
  cwd: FilePath
): boolean {
  return isNotNil(resolveCommandPath(definition.command, cwd));
}

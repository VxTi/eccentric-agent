import { isNil, isNotNil } from '@vxti/typed';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { getLspFilePaths, type ScopedConfigPaths } from '../config/discovery';
import {
  disabledServerConfigSchema,
  lspConfigSchema,
  lspServerConfigSchema,
} from './models';
import type { LspServerDefinition } from './types';

export const TYPESCRIPT_SERVER_NAME = 'typescript';

const BUILTIN_SOURCE_PATH = 'builtin';
const HANDSHAKE_ARGS = ['--stdio'];

export interface DiscoveredLspConfig {
  name: string;
  definition: LspServerDefinition;
  sourcePath: string;
}

export interface DisabledLspConfig {
  name: string;
  sourcePath: string;
}

export interface LspInitFailure {
  name: string;
  reason: string;
  sourcePath: string;
}

export interface DiscoveredLspServers {
  servers: DiscoveredLspConfig[];
  failures: LspInitFailure[];
  disabled: DisabledLspConfig[];
}

interface ScopedServerConfig {
  value: unknown;
  sourcePath: string;
}

interface ScopedFileConfig {
  filePath: string;
  servers: Record<string, unknown>;
  error?: Error;
}

export async function discoverLspServers(
  cwd: string
): Promise<DiscoveredLspServers> {
  const files = await readLspConfigFiles(getLspFilePaths(cwd));

  const failures: LspInitFailure[] = [];
  const disabled: DisabledLspConfig[] = [];
  const merged: Record<string, ScopedServerConfig> = {};

  files.forEach(file => {
    if (isNotNil(file.error)) {
      // A broken file is reported under its own path since the server names
      // inside it cannot be trusted.
      failures.push({
        name: file.filePath,
        reason: failureReason(file.error),
        sourcePath: file.filePath,
      });
      return;
    }
    Object.entries(file.servers).forEach(([name, value]) => {
      merged[name] = { value, sourcePath: file.filePath };
    });
  });

  const servers = Object.entries(merged)
    .map(([name, { value, sourcePath }]): DiscoveredLspConfig | undefined => {
      // Disabled servers are skipped before validation so an invalid entry
      // the user turned off cannot fail the whole file.
      if (isExplicitlyDisabled(value)) {
        disabled.push({ name, sourcePath });
        return undefined;
      }
      return parseServerConfig(name, value, sourcePath, failures);
    })
    .filter((entry): entry is DiscoveredLspConfig => !isNil(entry));

  return withBuiltins({ servers, failures, disabled });
}

// User-level config first, project-level last, so a server name defined in
// both levels resolves to the project definition.
async function readLspConfigFiles(
  paths: ScopedConfigPaths
): Promise<ScopedFileConfig[]> {
  const filePaths = [paths.user, paths.project].filter(
    (filePath): filePath is string => isNotNil(filePath) && existsSync(filePath)
  );
  if (filePaths.length === 0) return [];

  return Promise.all(filePaths.map(readLspConfigFile));
}

async function readLspConfigFile(filePath: string): Promise<ScopedFileConfig> {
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
): DiscoveredLspConfig | undefined {
  const parsed = lspServerConfigSchema.safeParse(value);
  if (!parsed.success) {
    failures.push({ name, reason: parsed.error.message, sourcePath });
    return undefined;
  }

  return {
    name,
    definition: {
      name,
      command: parsed.data.command,
      args: parsed.data.args ?? [],
      sourcePath,
    },
    sourcePath,
  };
}

function withBuiltins(result: DiscoveredLspServers): DiscoveredLspServers {
  const { servers, failures, disabled } = result;
  const typescriptHandled =
    servers.some(server => server.name === TYPESCRIPT_SERVER_NAME) ||
    disabled.some(entry => entry.name === TYPESCRIPT_SERVER_NAME);

  if (typescriptHandled) return result;

  return {
    servers: [
      ...servers,
      {
        name: TYPESCRIPT_SERVER_NAME,
        definition: {
          name: TYPESCRIPT_SERVER_NAME,
          command: 'typescript-language-server',
          args: HANDSHAKE_ARGS,
          sourcePath: BUILTIN_SOURCE_PATH,
        },
        sourcePath: BUILTIN_SOURCE_PATH,
      },
    ],
    failures,
    disabled,
  };
}

function isExplicitlyDisabled(value: unknown): boolean {
  return disabledServerConfigSchema.validate(value);
}

export function resolveCommandPath(
  command: string,
  cwd: string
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
  definition: LspServerDefinition,
  cwd: string
): boolean {
  return isNotNil(resolveCommandPath(definition.command, cwd));
}

export function failureReason(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

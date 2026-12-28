import {
  type FilePath,
  requiredEnv,
  MessageType,
} from '@eccentric-agent/utils';
import { isNil, isNotNil } from '@vxti/typed';
import { mapValues } from 'lodash-es';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import type { SessionEventEmitter } from '../session/session-event-emitter';
import { getMcpFilePaths, type ScopedConfigPaths } from '../config/discovery';
import {
  mcpConfigSchema,
  type McpServerConfig,
  mcpServerConfigSchema,
  type McpServerUrlConfig,
} from './models';

export interface DiscoveredMcpConfig {
  name: string;
  config: McpServerConfig;
  sourcePath: FilePath;
}

export interface DisabledMcpConfig {
  name: string;
  sourcePath: string;
}

interface ScopedServerConfig {
  value: unknown;
  sourcePath: string;
}

export interface DiscoveredMcpConfigs {
  configs: DiscoveredMcpConfig[];
  failures: McpInitFailure[];
  disabled: DisabledMcpConfig[];
}

export async function discoverMcpConfigs(
  cwd: string
): Promise<DiscoveredMcpConfigs> {
  const servers = await readMcpServerConfigs(getMcpFilePaths(cwd));
  if (isNil(servers)) return { configs: [], failures: [], disabled: [] };

  return partitionServerConfigs(servers);
}

// User-level config first, project-level last, so a server name defined in
// both levels resolves to the project definition.
async function readMcpServerConfigs(
  paths: ScopedConfigPaths
): Promise<Record<string, ScopedServerConfig> | undefined> {
  const filePaths = existingPaths([paths.user, paths.project]);
  if (filePaths.length === 0) return;

  const serverMaps = await Promise.all(
    filePaths.map(async filePath => ({
      filePath,
      servers: await readServerConfigMap(filePath),
    }))
  );

  const merged: Record<string, ScopedServerConfig> = {};
  serverMaps.forEach(({ filePath, servers }) =>
    Object.entries(servers).forEach(([name, value]) => {
      merged[name] = { value, sourcePath: filePath };
    })
  );
  return merged;
}

function existingPaths(paths: Array<string | undefined>): string[] {
  return paths.filter(
    (filePath): filePath is string => isNotNil(filePath) && existsSync(filePath)
  );
}

async function readServerConfigMap(
  filePath: string
): Promise<Record<string, unknown>> {
  const content = await readFile(filePath, 'utf8');
  const json: unknown = JSON.parse(content);
  const parsed = mcpConfigSchema.safeParse(json);

  if (!parsed.success) {
    return Promise.reject(parsed.error);
  }

  return parsed.data.mcpServers;
}

export interface McpInitFailure {
  name: string;
  reason: string;
  sourcePath: string;
}

function partitionServerConfigs(servers: Record<string, ScopedServerConfig>): {
  configs: DiscoveredMcpConfig[];
  failures: McpInitFailure[];
  disabled: DisabledMcpConfig[];
} {
  const failed: McpInitFailure[] = [];
  const disabled: DisabledMcpConfig[] = [];

  const configs = Object.entries(servers)
    .map(([name, { value, sourcePath }]): DiscoveredMcpConfig | undefined => {
      // Disabled servers are skipped before parsing so their env vars are
      // never resolved — a missing var in a disabled entry must not fail
      // the file.
      if (isExplicitlyDisabled(value)) {
        disabled.push({ name, sourcePath });
        return undefined;
      }
      return parseServerConfig(name, value, sourcePath, failed);
    })
    .filter((entry): entry is DiscoveredMcpConfig => !isNil(entry));

  return { configs, failures: failed, disabled };
}

function parseServerConfig(
  name: string,
  value: unknown,
  sourcePath: string,
  failed: McpInitFailure[]
): DiscoveredMcpConfig | undefined {
  const parsed = mcpServerConfigSchema.safeParse(value);
  if (!parsed.success) {
    failed.push({ name, reason: parsed.error.message, sourcePath });
    return undefined;
  }

  try {
    return {
      name,
      config: resolveConfigEnv(parsed.data),
      sourcePath,
    };
  } catch (err) {
    failed.push({ name, reason: makeErrorMessage(err), sourcePath });
    return undefined;
  }
}

function resolveConfigEnv(config: McpServerConfig): McpServerConfig {
  if ('command' in config) {
    return {
      ...config,
      command: resolveEnv(config.command),
      args: isNil(config.args) ? undefined : config.args.map(resolveEnv),
      env: isNil(config.env) ? undefined : mapValues(config.env, resolveEnv),
    };
  }

  return {
    ...config,
    headers: isNil(config.headers)
      ? undefined
      : mapValues(config.headers, resolveEnv),
    oauth: resolveOauthEnv(config.oauth),
  };
}

function resolveOauthEnv(
  oauth: McpServerUrlConfig['oauth']
): McpServerUrlConfig['oauth'] {
  if (isNil(oauth)) return undefined;

  return {
    ...oauth,
    clientId: resolveEnv(oauth.clientId),
    clientSecret: isNil(oauth.clientSecret)
      ? undefined
      : resolveEnv(oauth.clientSecret),
  };
}

function resolveEnv(value: string): string {
  return value.replace(/\$(\w+)\b/, (_, secretId: string) =>
    requiredEnv(secretId)
  );
}

function isExplicitlyDisabled(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { disabled?: unknown }).disabled === true
  );
}

interface ErrorLike {
  message: string;
  cause?: unknown;
}

const FAILURE_HINTS: Array<{ pattern: RegExp; hint: string }> = [
  {
    pattern: /ECONNREFUSED/,
    hint: 'the server may not be running or the port may be wrong',
  },
  {
    pattern: /\b(?:ENOTFOUND|EAI_AGAIN)\b/,
    hint: 'host not found — check the URL and DNS',
  },
  {
    pattern: /certificate/i,
    hint: 'TLS certificate could not be verified',
  },
  {
    pattern: /\bENOENT\b/,
    hint: 'command not found — check it is installed and on your PATH',
  },
  {
    pattern: /\b401\b|unauthorized/i,
    hint: 'authentication failed — check headers or OAuth configuration',
  },
];

export function makeErrorMessage(err: unknown): string {
  const message = composeErrorStack(err);
  const hint = FAILURE_HINTS.find(({ pattern }) => pattern.test(message))?.hint;

  return isNil(hint) ? message : `${message} (${hint})`;
}

function composeErrorStack(err: unknown): string {
  const messages: string[] = [];
  const seen = new Set<unknown>();
  let current: unknown = err;

  while (isErrorLike(current) && !seen.has(current)) {
    seen.add(current);
    messages.push(current.message);
    current = current.cause;
  }

  if (messages.length === 0) messages.push(String(err));

  return messages
    .filter((message, index) => messages.indexOf(message) === index)
    .join(': ');
}

function isErrorLike(value: unknown): value is ErrorLike {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as ErrorLike).message === 'string'
  );
}

export function emitFailedConfigs(
  eventEmitter: SessionEventEmitter,
  failed: McpInitFailure[]
): void {
  if (failed.length === 0) return;

  eventEmitter.emitMessage({
    type: MessageType.GENERIC,
    failure: true,
    content: `Failed to initialize the following MCPs:\n${failed.map(f => `- ${f.name}: ${f.reason}`).join('\n')}`,
  });
}

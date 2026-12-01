import type { mcp } from './types';
import { isNil } from '@vxti/typed';
import { mapValues } from 'lodash-es';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { emitMessage } from '../../events/emitters/messaging';
import { MessageType } from '../../types/messages';
import { requiredEnv } from '../../env';
import { getMcpFilePath } from '../config-discovery';
import { mcpConfigSchema, mcpServerConfigSchema } from './models';

export interface DiscoveredMcpConfig {
  name: string;
  config: mcp.Config;
}

export interface DisabledMcpConfig {
  name: string;
}

export interface DiscoveredMcpConfigs {
  configs: DiscoveredMcpConfig[];
  failures: McpInitFailure[];
  disabled: DisabledMcpConfig[];
}

export async function discoverMcpConfigs(
  cwd: string
): Promise<DiscoveredMcpConfigs> {
  const filePath = getMcpFilePath(cwd);
  if (isNil(filePath) || !existsSync(filePath))
    return { configs: [], failures: [], disabled: [] };

  const content = await readFile(filePath, 'utf8');
  const json: unknown = JSON.parse(content);
  const parsed = mcpConfigSchema.safeParse(json);

  if (!parsed.success) {
    return Promise.reject(parsed.error);
  }

  return partitionServerConfigs(parsed.data.mcpServers);
}

export interface McpInitFailure {
  name: string;
  reason: string;
}

function partitionServerConfigs(servers: Record<string, unknown>): {
  configs: DiscoveredMcpConfig[];
  failures: McpInitFailure[];
  disabled: DisabledMcpConfig[];
} {
  const failed: McpInitFailure[] = [];
  const disabled: DisabledMcpConfig[] = [];

  const configs = Object.entries(servers)
    .map(([name, value]): DiscoveredMcpConfig | undefined => {
      // Disabled servers are skipped before parsing so their env vars are
      // never resolved — a missing var in a disabled entry must not fail
      // the file.
      if (isExplicitlyDisabled(value)) {
        disabled.push({ name });
        return undefined;
      }
      return parseServerConfig(name, value, failed);
    })
    .filter((entry): entry is DiscoveredMcpConfig => !isNil(entry));

  return { configs, failures: failed, disabled };
}

function parseServerConfig(
  name: string,
  value: unknown,
  failed: McpInitFailure[]
): DiscoveredMcpConfig | undefined {
  const parsed = mcpServerConfigSchema.safeParse(value);
  if (!parsed.success) {
    failed.push({ name, reason: parsed.error.message });
    return undefined;
  }

  try {
    return { name, config: resolveConfigEnv(parsed.data) };
  } catch (err) {
    failed.push({ name, reason: failureReason(err) });
    return undefined;
  }
}

function resolveConfigEnv(config: mcp.Config): mcp.Config {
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
  oauth: mcp.UrlConfig['oauth']
): mcp.UrlConfig['oauth'] {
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

export function failureReason(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function emitFailedConfigs(failed: McpInitFailure[]): void {
  if (failed.length === 0) return;

  emitMessage({
    type: MessageType.GENERIC,
    failure: true,
    content: `Failed to initialize the following MCPs:\n${failed.map(f => `- ${f.name}: ${f.reason}`).join('\n')}`,
  });
}

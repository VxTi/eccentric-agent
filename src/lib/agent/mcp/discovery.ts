import type { mcp } from './types';
import { isNil } from '@vxti/typed';
import * as fs from 'node:fs';
import { emitMessage } from '../../events/messaging';
import { MessageType } from '../../types/messages';
import { getMcpFilePath } from '../config-discovery';
import { mcpConfigSchema, mcpServerConfigSchema } from './models';

export interface DiscoveredMcpConfig {
  name: string;
  config: mcp.Config;
}

export async function discoverMcpConfigs(
  cwd: string
): Promise<DiscoveredMcpConfig[]> {
  const filePath = getMcpFilePath(cwd);
  if (isNil(filePath) || !fs.existsSync(filePath)) return [];

  const content = await fs.promises.readFile(filePath, 'utf8');
  const json: unknown = JSON.parse(content);
  const parsed = mcpConfigSchema.safeParse(json);

  if (!parsed.success) {
    return Promise.reject(parsed.error);
  }

  return selectEnabledConfigs(parsed.data.mcpServers);
}

interface McpInitFailure {
  name: string;
  reason: string;
}

function selectEnabledConfigs(
  servers: Record<string, unknown>
): DiscoveredMcpConfig[] {
  const failed: McpInitFailure[] = [];

  const configs = Object.entries(servers)
    .map(([name, value]): DiscoveredMcpConfig | undefined => {
      const parsed = mcpServerConfigSchema.safeParse(value);
      if (!parsed.success) {
        failed.push({ name, reason: parsed.error.message });
        return undefined;
      }

      return { name, config: parsed.data };
    })
    .filter(
      (entry): entry is DiscoveredMcpConfig =>
        !isNil(entry) && !entry.config.disabled
    );

  emitFailedConfigs(failed);

  return configs;
}

function emitFailedConfigs(failed: McpInitFailure[]): void {
  if (failed.length === 0) return;

  emitMessage({
    type: MessageType.GENERIC,
    failure: true,
    content: `Failed to initialize the following MCPs:\n${failed.map(f => `- ${f.name}: ${f.reason}`).join('\n')}`,
  });
}

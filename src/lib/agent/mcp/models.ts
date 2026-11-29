import { z } from 'zod';
import { requiredEnv } from '../../env';

const sharedMcpConfig = z.object({
  autoApprove: z.optional(z.array(z.string())),
  disabled: z.optional(z.boolean()),
  oauth: z.optional(
    z.object({
      enabled: z.boolean(),
      clientId: z.string().transform(resolveEnv),
      clientSecret: z.optional(z.string().transform(resolveEnv)),
      scopes: z.optional(z.array(z.string())),
    })
  ),
});

function resolveEnv(value: string): string {
  return value.replace(/\$(\w+)\b/, (_, secretId: string) =>
    requiredEnv(secretId)
  );
}

const commandConfig = z.object({
  ...sharedMcpConfig.shape,
  command: z.string(),
  args: z.optional(z.array(z.string())),
  env: z.optional(z.record(z.string(), z.string())),
});

export enum McpUrlTransport {
  HTTP = 'http',
  SSE = 'sse',
}

const urlConfig = z.object({
  ...sharedMcpConfig.shape,
  url: z.string(),
  transport: z.optional(z.enum(McpUrlTransport)).default(McpUrlTransport.HTTP),
  headers: z.optional(z.record(z.string(), z.string().transform(resolveEnv))),
});

export const mcpServerConfigSchema = z.union([commandConfig, urlConfig]);
export type McpServerCommandConfig = z.infer<typeof commandConfig>;
export type McpServerUrlConfig = z.infer<typeof urlConfig>;

const serverMap = z.record(z.string(), z.unknown());

export const mcpConfigSchema = z
  .union([
    z.object({ mcpServers: serverMap }),
    z.object({ servers: serverMap }),
  ])
  .transform(config =>
    'mcpServers' in config ? config : { mcpServers: config.servers }
  );

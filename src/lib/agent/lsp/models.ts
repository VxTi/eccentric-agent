import { z } from 'zod';

export const lspServerConfigSchema = z.object({
  command: z.string(),
  args: z.optional(z.array(z.string())),
  disabled: z.optional(z.boolean()),
});

export type LspServerConfig = z.infer<typeof lspServerConfigSchema>;

const serverMap = z.record(z.string(), z.unknown());

export const lspConfigSchema = z.object({
  languageServers: z.optional(serverMap),
});

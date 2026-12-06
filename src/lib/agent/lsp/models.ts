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

export const disabledServerConfigSchema = z.looseObject({
  disabled: z.literal(true),
});

const lspPositionSchema = z.looseObject({
  line: z.number(),
  character: z.number(),
});

export const diagnosticSchema = z.looseObject({
  range: z.looseObject({ start: lspPositionSchema, end: lspPositionSchema }),
  message: z.string(),
  severity: z.optional(z.number()),
  source: z.optional(z.string()),
  code: z.optional(z.union([z.string(), z.number()])),
});

export const requestMessageSchema = z.looseObject({ id: z.number() });

export const responseSchema = z.looseObject({
  result: z.optional(z.unknown()),
  error: z.optional(z.looseObject({ code: z.number(), message: z.string() })),
});

export const notificationSchema = z.looseObject({
  method: z.string(),
  params: z.optional(z.unknown()),
});

export const diagnosticsReportSchema = z.looseObject({
  uri: z.string(),
  diagnostics: z.array(z.unknown()),
});

export const METHOD_NOT_FOUND = -32601;

export const methodNotFoundErrorSchema = z.looseObject({
  code: z.literal(METHOD_NOT_FOUND),
});

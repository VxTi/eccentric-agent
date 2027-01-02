import * as z from 'zod';

export const lspServerConfigSchema = z.object({
  command: z.string(),
  args: z.optional(z.array(z.string())),
  disabled: z.optional(z.boolean()),
});
export type LspServerConfig = z.infer<typeof lspServerConfigSchema>;

export enum LspServerCapability {
  HOVER_PROVIDER = 'hoverProvider',
  DEFINITION_PROVIDER = 'definitionProvider',
  DECLARATION_PROVIDER = 'declarationProvider',
  IMPLEMENTATION_PROVIDER = 'implementationProvider',
  TYPE_DEFINITION_PROVIDER = 'typeDefinitionProvider',
  REFERENCE_PROVIDER = 'referencesProvider',
  DOCUMENT_SYMBOL_PROVIDER = 'documentSymbolProvider',
  WORKSPACE_SYMBOL_PROVIDER = 'workspaceSymbolProvider',
  COMPLETION_PROVIDER = 'completionProvider',
  SIGNATURE_HELP_PROVIDER = 'signatureHelpProvider',
  RENAME_PROVIDER = 'renameProvider',
  DOCUMENT_FORMATTING_PROVIDER = 'documentFormattingProvider',
  DOCUMENT_HIGHLIGHT_PROVIDER = 'documentHighlightProvider',
  CODE_ACTION_PROVDIER = 'codeActionProvider',
  DIAGNOSTIC_PROVIDER = 'diagnosticProvider',
  TEXT_DOCUMENT_SYNC = 'textDocumentSync',
}

// LSP capabilities arrive either as `true` or as an options object; an object
// configures the capability and therefore also enables it.
const capabilityProviderSchema = z.union([
  z.boolean(),
  z.record(z.string(), z.unknown()),
]);
const providerCapabilitySchema = z.optional(capabilityProviderSchema);

const textDocumentSyncSchema = z.optional(
  z.union([z.number(), z.record(z.string(), z.unknown())])
);

export const serverCapabilitiesSchema = z.looseObject({
  [LspServerCapability.HOVER_PROVIDER]: providerCapabilitySchema,
  [LspServerCapability.DEFINITION_PROVIDER]: providerCapabilitySchema,
  [LspServerCapability.DECLARATION_PROVIDER]: providerCapabilitySchema,
  [LspServerCapability.IMPLEMENTATION_PROVIDER]: providerCapabilitySchema,
  [LspServerCapability.TYPE_DEFINITION_PROVIDER]: providerCapabilitySchema,
  [LspServerCapability.REFERENCE_PROVIDER]: providerCapabilitySchema,
  [LspServerCapability.DOCUMENT_SYMBOL_PROVIDER]: providerCapabilitySchema,
  [LspServerCapability.WORKSPACE_SYMBOL_PROVIDER]: providerCapabilitySchema,
  [LspServerCapability.COMPLETION_PROVIDER]: providerCapabilitySchema,
  [LspServerCapability.SIGNATURE_HELP_PROVIDER]: providerCapabilitySchema,
  [LspServerCapability.RENAME_PROVIDER]: providerCapabilitySchema,
  [LspServerCapability.DOCUMENT_FORMATTING_PROVIDER]: providerCapabilitySchema,
  [LspServerCapability.DOCUMENT_HIGHLIGHT_PROVIDER]: providerCapabilitySchema,
  [LspServerCapability.CODE_ACTION_PROVDIER]: providerCapabilitySchema,
  [LspServerCapability.DIAGNOSTIC_PROVIDER]: providerCapabilitySchema,
  [LspServerCapability.TEXT_DOCUMENT_SYNC]: textDocumentSyncSchema,
});

export type ServerCapabilities = z.infer<typeof serverCapabilitiesSchema>;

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

export const serverRequestMessageSchema = z.looseObject({
  id: z.number(),
  method: z.string(),
  params: z.optional(z.unknown()),
});

export const configurationParamsSchema = z.looseObject({
  items: z.array(z.unknown()).optional(),
});

export const lspRangeSchema = z.looseObject({
  start: lspPositionSchema,
  end: lspPositionSchema,
});

export const locationSchema = z.looseObject({
  uri: z.string(),
  range: lspRangeSchema,
});

export const locationLinkSchema = z.looseObject({
  targetUri: z.string(),
  targetRange: lspRangeSchema,
});

export const textEditSchema = z.looseObject({
  range: lspRangeSchema,
  newText: z.string(),
});

export const workspaceEditSchema = z.looseObject({
  changes: z.optional(z.record(z.string(), z.array(textEditSchema))),
  documentChanges: z.optional(
    z.array(
      z.looseObject({
        textDocument: z.looseObject({ uri: z.string() }),
        edits: z.array(textEditSchema),
      })
    )
  ),
});

export const markupContentSchema = z.looseObject({
  kind: z.string(),
  value: z.string(),
});

export const markedStringSchema = z.union([
  z.string(),
  z.looseObject({ language: z.string(), value: z.string() }),
]);

export const hoverSchema = z.looseObject({
  contents: z.union([
    markupContentSchema,
    markedStringSchema,
    z.array(markedStringSchema),
  ]),
});

export interface DocumentSymbol {
  name: string;
  kind: number;
  children?: DocumentSymbol[];
}

export const documentSymbolSchema: z.ZodType<DocumentSymbol> = z.lazy(() =>
  z.looseObject({
    name: z.string(),
    kind: z.number(),
    children: z.optional(z.array(documentSymbolSchema)),
  })
);

export const symbolInformationSchema = z.looseObject({
  name: z.string(),
  kind: z.number(),
  location: locationSchema,
});

export const completionItemSchema = z.looseObject({
  label: z.string(),
  detail: z.optional(z.string()),
});

export const completionListSchema = z.looseObject({
  items: z.array(completionItemSchema),
});

export const signatureInformationSchema = z.looseObject({
  label: z.string(),
});

export const signatureHelpSchema = z.looseObject({
  signatures: z.array(signatureInformationSchema),
  activeSignature: z.optional(z.number()),
});

export const commandSchema = z.looseObject({
  title: z.string(),
  command: z.string(),
});

export const codeActionSchema = z.looseObject({
  title: z.string(),
  kind: z.optional(z.string()),
  edit: z.optional(workspaceEditSchema),
  command: z.optional(commandSchema),
});

export const documentDiagnosticReportSchema = z.looseObject({
  kind: z.optional(z.string()),
  items: z.array(diagnosticSchema),
});

export const textDocumentPositionParamsSchema = z.looseObject({
  textDocument: z.looseObject({ uri: z.string() }),
  position: lspPositionSchema,
});

export const referenceParamsSchema = z.looseObject({
  textDocument: z.looseObject({ uri: z.string() }),
  position: lspPositionSchema,
  context: z.looseObject({ includeDeclaration: z.boolean() }),
});

export const renameParamsSchema = z.looseObject({
  textDocument: z.looseObject({ uri: z.string() }),
  position: lspPositionSchema,
  newName: z.string(),
});

export const formattingParamsSchema = z.looseObject({
  textDocument: z.looseObject({ uri: z.string() }),
  options: z.looseObject({
    tabSize: z.number(),
    insertSpaces: z.boolean(),
  }),
});

export const codeActionParamsSchema = z.looseObject({
  textDocument: z.looseObject({ uri: z.string() }),
  range: lspRangeSchema,
  context: z.looseObject({ diagnostics: z.array(z.unknown()) }),
});

export const initializeParamsSchema = z.looseObject({
  processId: z.optional(z.number()),
  rootUri: z.optional(z.string()),
  capabilities: z.looseObject({}),
});

const textDocumentIdentifierOnlyParamsSchema = z.looseObject({
  textDocument: z.looseObject({ uri: z.string() }),
});

const hoverResult = z.union([hoverSchema, z.null()]);

const locationResult = z.union([
  locationSchema,
  locationLinkSchema,
  z.array(locationSchema),
  z.array(locationLinkSchema),
  z.null(),
]);

const locationArrayResult = z.union([z.array(locationSchema), z.null()]);

const documentSymbolResult = z.union([
  z.array(documentSymbolSchema),
  z.array(symbolInformationSchema),
  z.null(),
]);

const completionResult = z.union([
  z.array(completionItemSchema),
  completionListSchema,
  z.null(),
]);

const signatureHelpResult = z.union([signatureHelpSchema, z.null()]);

const renameResult = z.union([workspaceEditSchema, z.null()]);

const textEditArrayResult = z.union([z.array(textEditSchema), z.null()]);

// A bare Command (title + command) also parses as a CodeAction, whose optional
// fields subsume it — one schema validates both result shapes.
const codeActionResult = z.union([z.array(codeActionSchema), z.null()]);

const diagnosticResult = z.union([documentDiagnosticReportSchema, z.null()]);

export const lspMethodSchemas = {
  initialize: { params: initializeParamsSchema, result: z.unknown() },
  shutdown: { params: z.null(), result: z.null() },
  'textDocument/hover': {
    params: textDocumentPositionParamsSchema,
    result: hoverResult,
  },
  'textDocument/definition': {
    params: textDocumentPositionParamsSchema,
    result: locationResult,
  },
  'textDocument/implementation': {
    params: textDocumentPositionParamsSchema,
    result: locationResult,
  },
  'textDocument/typeDefinition': {
    params: textDocumentPositionParamsSchema,
    result: locationResult,
  },
  'textDocument/declaration': {
    params: textDocumentPositionParamsSchema,
    result: locationResult,
  },
  'textDocument/references': {
    params: referenceParamsSchema,
    result: locationArrayResult,
  },
  'textDocument/documentSymbol': {
    params: textDocumentIdentifierOnlyParamsSchema,
    result: documentSymbolResult,
  },
  'textDocument/completion': {
    params: textDocumentPositionParamsSchema,
    result: completionResult,
  },
  'textDocument/signatureHelp': {
    params: textDocumentPositionParamsSchema,
    result: signatureHelpResult,
  },
  'textDocument/rename': {
    params: renameParamsSchema,
    result: renameResult,
  },
  'textDocument/formatting': {
    params: formattingParamsSchema,
    result: textEditArrayResult,
  },
  'textDocument/codeAction': {
    params: codeActionParamsSchema,
    result: codeActionResult,
  },
  'textDocument/diagnostic': {
    params: textDocumentIdentifierOnlyParamsSchema,
    result: diagnosticResult,
  },
} as const;

export type LspMethod = keyof typeof lspMethodSchemas;

export type LspRequestParams<M extends LspMethod> = z.output<
  (typeof lspMethodSchemas)[M]['params']
>;

export type LspRequestResult<M extends LspMethod> = z.output<
  (typeof lspMethodSchemas)[M]['result']
>;

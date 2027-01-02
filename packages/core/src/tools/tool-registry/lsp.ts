import {
  isEmptyArray,
  isNil,
  isNonEmptyArray,
  isNonEmptyString,
  isNotNil,
  type Nullable,
} from '@vxti/typed';
import { isString } from 'lodash-es';
import { readFileSync, writeFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as z from 'zod';
import { Result, abbreviatePath, type FilePath } from '@eccentric-agent/utils';
import {
  type codeActionSchema,
  type completionItemSchema,
  type completionListSchema,
  type hoverSchema,
  isMethodNotFound,
  type locationLinkSchema,
  type locationSchema,
  type lspRangeSchema,
  type markedStringSchema,
  type markupContentSchema,
  type signatureHelpSchema,
  type symbolInformationSchema,
  type Diagnostic,
  type DocumentSymbol,
  getLanguageIdFromPath,
  type LanguageServer,
} from '../../lsp';
import { createTool } from '../tool-definition';
import { makeErrorMessage } from '../../mcp';
import {
  applyTextEdits,
  applyWorkspaceEdit,
  type AppliedEdit,
  type WorkspaceEdit,
} from './lsp-edits';

export const lsp = createTool({
  internalName: 'lsp',
  name: 'Code',
  acpKind: 'other',
  description:
    'Queries language servers for code intelligence about a single file:' +
    ' diagnostics (type and lint errors), hover (type and symbol information at a' +
    ' position), definition, implementation, typeDefinition and declaration,' +
    ' references, completion, signatureHelp, and documentSymbol (a structural' +
    ' outline of the file). codeAction lists the quick fixes at a position, or' +
    ' applies one via `actionIndex`; rename renames the symbol at a position to' +
    ' `newName`; both write the affected files to disk. format applies the' +
    " server's formatting edits and writes the file. Prefer this over reading an" +
    ' entire file whenever you need to know what a symbol is, where it is defined' +
    ' or used, or whether the file compiles — one targeted query answers that' +
    ' without scanning the whole file. It resolves the matching language server' +
    ' for the file (configured language servers plus the built-in TypeScript' +
    ' server) and auto-activates it on first use; files whose language has no' +
    ' language server return an error. Line and' +
    ' character positions are 1-based.',

  get inputSchema() {
    return inputSchema;
  },
  get outputSchema() {
    return outputSchema;
  },

  async handle({ input, toolContext: { agent, host, signal } }) {
    const { action, filePath } = input;
    const absolutePath = isAbsolute(filePath)
      ? filePath
      : join(agent.cwd, filePath);
    const displayFilePath = displayPath(absolutePath, agent.cwd);

    const serverName = await host.resolveLspServer(absolutePath);
    if (!serverName.hasValue()) {
      return Result.Error(
        `No language server available for ${getLanguageIdFromPath(absolutePath)} files`
      );
    }
    const name = serverName.value();
    let server = host.getActiveLspServer(name);
    if (!server.hasValue()) {
      try {
        await host.activateLspServer(name);
        server = host.getActiveLspServer(name);
      } catch (err) {
        return Result.Error(makeErrorMessage(err));
      }
    }
    if (!server.hasValue()) {
      return Result.Error(`Language server "${name}" could not be activated`);
    }
    const languageServer: LanguageServer = server.value();

    try {
      const { line, character } = input;
      const maybePosition = toLspPosition(line, character);
      if (POSITIONAL_ACTIONS.has(action) && isNil(maybePosition)) {
        return Result.Error(
          `action "${action}" requires "line" and "character"`
        );
      }
      // Only positional actions send a position in their request, and those
      // were guarded above, so the fallback coordinates are never sent.
      const position = maybePosition ?? { line: 0, character: 0 };

      const text = await readFile(absolutePath, 'utf8');
      const uri = fileUri(absolutePath);
      languageServer.syncDocument(
        uri,
        getLanguageIdFromPath(absolutePath),
        text
      );

      switch (action) {
        case LspAction.HOVER: {
          const result = await languageServer.request(
            'textDocument/hover',
            { textDocument: { uri }, position },
            signal
          );
          return makeToolOutput(action, displayFilePath, formatHover(result));
        }

        case LspAction.DEFINITION:
        case LspAction.IMPLEMENTATION:
        case LspAction.TYPE_DEFINITION:
        case LspAction.DECLARATION: {
          const result = await languageServer.request(
            `textDocument/${action}`,
            { textDocument: { uri }, position },
            signal
          );
          return makeToolOutput(
            action,
            displayFilePath,
            formatLocations(result, agent.cwd)
          );
        }

        case LspAction.REFERENCES: {
          const result = await languageServer.request(
            'textDocument/references',
            {
              textDocument: { uri },
              position,
              context: { includeDeclaration: true },
            },
            signal
          );
          return makeToolOutput(
            action,
            displayFilePath,
            formatLocations(result, agent.cwd)
          );
        }

        case LspAction.COMPLETION: {
          const result = await languageServer.request(
            'textDocument/completion',
            { textDocument: { uri }, position },
            signal
          );
          return makeToolOutput(
            action,
            displayFilePath,
            formatCompletions(result)
          );
        }

        case LspAction.SIGNATURE_HELP: {
          const result = await languageServer.request(
            'textDocument/signatureHelp',
            { textDocument: { uri }, position },
            signal
          );
          return makeToolOutput(
            action,
            displayFilePath,
            formatSignatureHelp(result)
          );
        }

        case LspAction.DOCUMENT_SYMBOL: {
          const result = await languageServer.request(
            'textDocument/documentSymbol',
            { textDocument: { uri } },
            signal
          );
          return makeToolOutput(action, displayFilePath, formatSymbols(result));
        }

        case LspAction.DIAGNOSTICS: {
          const pulled = await pullDiagnostics(languageServer, uri, signal);
          const diagnostics =
            pulled ?? (await languageServer.waitForDiagnostics(uri));

          if (isEmptyArray(diagnostics)) {
            return makeToolOutput(
              action,
              displayFilePath,
              'No diagnostics reported.'
            );
          }

          const output = diagnostics
            .map(
              d => `${severityTag(d)}${formatDiagnostic(d, displayFilePath)}`
            )
            .join('\n');
          return makeToolOutput(action, displayFilePath, output);
        }

        case LspAction.RENAME: {
          if (isNil(input.newName)) {
            return Result.Error('action "rename" requires "newName"');
          }

          const edit = await languageServer.request(
            'textDocument/rename',
            { textDocument: { uri }, position, newName: input.newName },
            signal
          );
          if (isNil(edit)) {
            return Result.Error('Server cannot rename at this position');
          }

          const output = applyWorkspaceEditToFiles(edit, agent.cwd);
          return makeToolOutput(action, displayFilePath, output);
        }

        case LspAction.FORMAT: {
          const edits = await languageServer.request(
            'textDocument/formatting',
            {
              textDocument: { uri },
              options: {
                tabSize: input.tabSize ?? 2,
                insertSpaces: input.insertSpaces ?? true,
              },
            },
            signal
          );
          const textEdits = edits ?? [];
          if (isEmptyArray(textEdits)) {
            return makeToolOutput(
              action,
              displayFilePath,
              'Already formatted.'
            );
          }

          await writeFile(
            absolutePath,
            applyTextEdits(text, textEdits),
            'utf8'
          );
          return makeToolOutput(
            action,
            displayFilePath,
            `Formatted ${textEdits.length} edit${
              textEdits.length === 1 ? '' : 's'
            } in ${displayFilePath}`
          );
        }

        case LspAction.CODE_ACTION: {
          const result = await languageServer.request(
            'textDocument/codeAction',
            {
              textDocument: { uri },
              range: { start: position, end: position },
              context: { diagnostics: [] },
            },
            signal
          );
          const actions = result ?? [];

          if (isNil(input.actionIndex)) {
            return makeToolOutput(
              action,
              displayFilePath,
              formatCodeActions(actions)
            );
          }

          const applied = applyCodeAction(
            actions,
            input.actionIndex,
            agent.cwd
          );
          if (applied.ok) {
            return makeToolOutput(action, displayFilePath, applied.data);
          }
          return applied;
        }
      }
    } catch (err) {
      return Result.Error(makeErrorMessage(err));
    }
  },

  formatArguments: input => formatCall(input),

  inputToString: ({ input }) => formatCall(input),

  outputToString({ output: { output }, context: { action, filePath } }) {
    return `Code \`${action}\` \`${filePath}\`\n\`\`\`plaintext\n${output}\n\`\`\``;
  },
});

export enum LspAction {
  DIAGNOSTICS = 'diagnostics',
  HOVER = 'hover',
  DEFINITION = 'definition',
  REFERENCES = 'references',
  DOCUMENT_SYMBOL = 'documentSymbol',
  IMPLEMENTATION = 'implementation',
  TYPE_DEFINITION = 'typeDefinition',
  DECLARATION = 'declaration',
  COMPLETION = 'completion',
  SIGNATURE_HELP = 'signatureHelp',
  RENAME = 'rename',
  FORMAT = 'format',
  CODE_ACTION = 'codeAction',
}

const inputSchema = z.object({
  action: z
    .enum(LspAction)
    .describe(
      'The language-server query to run: `diagnostics` lists the file problems,' +
        ' `hover` shows type/symbol information at a position, `definition`,' +
        ' `implementation`, `typeDefinition` and `declaration` find where the' +
        ' symbol at a position is defined or implemented, `references` lists the' +
        " symbol's usages, `completion` lists completions at a position," +
        ' `signatureHelp` shows the signatures active at a position,' +
        ' `documentSymbol` outlines the file, `codeAction` lists the quick fixes' +
        ' at a position or applies one via `actionIndex`, `rename` renames the' +
        ' symbol at a position to `newName` (writes the affected files), and' +
        ' `format` formats the file (writes it). Positions are 1-based.'
    ),
  filePath: z
    .string()
    .describe(
      'Path of the file to query, absolute or relative to the project root'
    ),
  line: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe(
      '1-based line number; REQUIRED for hover, definition, references,' +
        ' implementation, typeDefinition, declaration, completion,' +
        ' signatureHelp, rename and codeAction'
    ),
  character: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe(
      '1-based column; REQUIRED for hover, definition, references,' +
        ' implementation, typeDefinition, declaration, completion,' +
        ' signatureHelp, rename and codeAction'
    ),
  newName: z
    .string()
    .optional()
    .describe('New symbol name; REQUIRED for the rename action'),
  actionIndex: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe(
      'Selects the code action to apply by index; omit to list available actions'
    ),
  tabSize: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe('Spaces per indentation level for the format action (default 2)'),
  insertSpaces: z
    .boolean()
    .optional()
    .describe(
      'Whether the format action should indent with spaces (default true)'
    ),
});

const outputSchema = z.object({
  output: z.string().describe('Formatted query result'),
});

export type LspInput = z.infer<typeof inputSchema>;
const POSITIONAL_ACTIONS: ReadonlySet<LspAction> = new Set([
  LspAction.HOVER,
  LspAction.DEFINITION,
  LspAction.REFERENCES,
  LspAction.IMPLEMENTATION,
  LspAction.TYPE_DEFINITION,
  LspAction.DECLARATION,
  LspAction.COMPLETION,
  LspAction.SIGNATURE_HELP,
  LspAction.RENAME,
  LspAction.CODE_ACTION,
]);

/** LSP `SymbolKind` numeric values → readable names. */
const SYMBOL_KINDS: Record<number, string> = {
  1: 'File',
  2: 'Module',
  3: 'Namespace',
  4: 'Package',
  5: 'Class',
  6: 'Method',
  7: 'Property',
  8: 'Field',
  9: 'Constructor',
  10: 'Enum',
  11: 'Interface',
  12: 'Function',
  13: 'Variable',
  14: 'Constant',
  15: 'String',
  16: 'Number',
  17: 'Boolean',
  18: 'Array',
  19: 'Object',
  20: 'Key',
  21: 'Null',
  22: 'EnumMember',
  23: 'Struct',
  24: 'Event',
  25: 'Operator',
  26: 'TypeParameter',
};

/** LSP `DiagnosticSeverity` numeric values → readable names. */
const DIAGNOSTIC_SEVERITIES: Record<number, string> = {
  1: 'Error',
  2: 'Warning',
  3: 'Information',
  4: 'Hint',
};

/** The validated LSP result shapes the formatters below consume. */
type MarkupContent = z.infer<typeof markupContentSchema>;
type MarkedString = z.infer<typeof markedStringSchema>;
type Hover = z.infer<typeof hoverSchema>;
type Location = z.infer<typeof locationSchema>;
type LocationLink = z.infer<typeof locationLinkSchema>;
type LocationResult =
  | Location
  | LocationLink
  | Location[]
  | LocationLink[]
  | null;
type SymbolInformation = z.infer<typeof symbolInformationSchema>;
type SymbolResult = DocumentSymbol[] | SymbolInformation[];
type CompletionItem = z.infer<typeof completionItemSchema>;
type CompletionList = z.infer<typeof completionListSchema>;
type CompletionResult = CompletionList | CompletionItem[] | null;
type SignatureHelp = z.infer<typeof signatureHelpSchema>;
type CodeAction = z.infer<typeof codeActionSchema>;

/**
 * Converts the tool's 1-based `line`/`character` into the 0-based position the
 * LSP protocol expects. Undefined unless both coordinates are present.
 */
export function toLspPosition(
  line?: number,
  character?: number
): { line: number; character: number } | undefined {
  if (isNil(line) || isNil(character)) return undefined;
  return { line: line - 1, character: character - 1 };
}

/** A `file://` URI for an absolute file path, percent-encoding special characters. */
export function fileUri(filePath: string): string {
  return pathToFileURL(filePath).href;
}

/** One diagnostic as `path:line:col  message  [source]` (1-based line/col). */
export function formatDiagnostic(d: Diagnostic, filePath: string): string {
  const { line, character } = d.range.start;
  const source = isNonEmptyString(d.source) ? `  [${d.source}]` : '';
  return `${filePath}:${line + 1}:${character + 1}  ${d.message}${source}`;
}

/**
 * Normalizes an LSP hover `contents` payload — `MarkupContent`, a plain string,
 * or `{ language, value }` pairs, alone or in an array — to a plain string.
 */
export function formatHover(result: Hover | null): string {
  if (isNil(result) || isNil(result.contents)) {
    return 'No hover information.';
  }

  const parts = Array.isArray(result.contents)
    ? result.contents
    : [result.contents];
  const text = parts.map(hoverPartToText).join('\n\n');

  return isNonEmptyString(text) ? text : 'No hover information.';
}

function hoverPartToText(part: MarkupContent | MarkedString): string {
  if (isString(part)) return part;

  if (isString(part.language)) {
    return `\`\`\`${part.language}\n${part.value}\n\`\`\``;
  }
  return part.value;
}

/**
 * Normalizes a definition or references result — a `Location`, a `Location[]`,
 * a `LocationLink[]`, or null — into a deduplicated list of abbreviated
 * `path:line:col` rows with 1-based positions.
 */
export function formatLocations(result: LocationResult, cwd: FilePath): string {
  const labels: string[] = [];
  const seen = new Set<string>();

  for (const { uri, range } of locationEntries(result)) {
    const label = `${displayPath(locationPath(uri, cwd), cwd)}:${range.start.line + 1}:${range.start.character + 1}`;
    if (seen.has(label)) continue;
    seen.add(label);
    labels.push(label);
  }

  return isNonEmptyArray(labels) ? labels.join('\n') : 'No results found.';
}

interface LocationEntry {
  uri: string;
  range: z.infer<typeof lspRangeSchema>;
}

/** Normalizes `Location`s, `LocationLink`s, arrays of either, or null. */
function locationEntries(result: LocationResult): LocationEntry[] {
  if (isNil(result)) return [];

  const candidates = Array.isArray(result) ? result : [result];
  return candidates.map(toLocationEntry);
}

/** A `LocationLink` carries `target*` fields instead of `uri`/`range`. */
function isLocationLink(entry: Location | LocationLink): entry is LocationLink {
  return 'targetUri' in entry;
}

function toLocationEntry(entry: Location | LocationLink): LocationEntry {
  return isLocationLink(entry)
    ? { uri: entry.targetUri, range: entry.targetRange }
    : { uri: entry.uri, range: entry.range };
}

/** A location URI as an absolute filesystem path, anchored at `cwd` if needed. */
export function locationPath(uri: string, cwd: FilePath): FilePath {
  const withoutScheme = uri.startsWith('file://')
    ? uri.slice('file://'.length)
    : uri;
  return isAbsolute(withoutScheme) ? withoutScheme : join(cwd, withoutScheme);
}

/** An absolute path in abbreviated display form: `<project>/…` or `~/…`. */
function displayPath(filePath: FilePath, projectRoot: FilePath): string {
  return abbreviatePath(filePath, projectRoot);
}

/**
 * Normalizes a document-symbol result into a flattened outline. Hierarchical
 * `DocumentSymbol[]` entries are indented by nesting depth; flat
 * `SymbolInformation[]` entries render as-is. Each line is `name (kindName)`.
 */
export function formatSymbols(result: Nullable<SymbolResult>): string {
  const symbols = isNil(result) ? [] : result;
  if (symbols.length === 0) return 'No symbols found.';

  const lines: string[] = [];
  const walk = (
    entries: (DocumentSymbol | SymbolInformation)[],
    depth: number
  ): void => {
    for (const entry of entries) {
      lines.push(
        `${'  '.repeat(depth)}${entry.name} (${symbolKindName(entry.kind)})`
      );
      if (isSymbolInformation(entry)) continue;
      if (isNotNil(entry.children)) walk(entry.children, depth + 1);
    }
  };
  walk(symbols, 0);

  return isNonEmptyArray(lines) ? lines.join('\n') : 'No symbols found.';
}

/** `SymbolInformation` entries carry a `location`; `DocumentSymbol`s nest. */
function isSymbolInformation(
  entry: DocumentSymbol | SymbolInformation
): entry is SymbolInformation {
  return 'location' in entry;
}

function symbolKindName(kind: number): string {
  return SYMBOL_KINDS[kind] ?? 'Symbol';
}

/** One `CompletionItem` per line: `label`, plus ` (detail)` when present. */
export function formatCompletions(result: CompletionResult): string {
  const items = completionItems(result);
  if (isEmptyArray(items)) return 'No completions.';

  return items
    .map(item => {
      const detail = isNonEmptyString(item.detail) ? ` (${item.detail})` : '';
      return `${item.label}${detail}`;
    })
    .join('\n');
}

/** Accepts a `CompletionList` (`{ items }`) or a bare `CompletionItem[]`. */
function completionItems(result: CompletionResult): CompletionItem[] {
  if (isNil(result)) return [];
  return Array.isArray(result) ? result : result.items;
}

/**
 * Renders the signatures of a `SignatureHelp` result, one per line, marking the
 * active signature (the first one when `activeSignature` is absent) with `* `.
 */
export function formatSignatureHelp(result: SignatureHelp | null): string {
  if (isNil(result) || isEmptyArray(result.signatures)) {
    return 'No signature help.';
  }

  const active = result.activeSignature ?? 0;
  return result.signatures
    .map(
      (signature, index) => `${index === active ? '* ' : ''}${signature.label}`
    )
    .join('\n');
}

/**
 * Pull diagnostics via `textDocument/diagnostic`, or undefined when the server
 * does not implement the method — push diagnostics remain the fallback.
 */
async function pullDiagnostics(
  server: LanguageServer,
  uri: string,
  signal?: AbortSignal
): Promise<Diagnostic[] | undefined> {
  try {
    const report = await server.request(
      'textDocument/diagnostic',
      { textDocument: { uri } },
      signal
    );
    return isNil(report) ? undefined : report.items;
  } catch (err) {
    if (!isMethodNotFound(err)) throw err;
    return undefined;
  }
}

/** `[Error] `-style tag for a diagnostic, empty when no severity is reported. */
function severityTag(d: Diagnostic): string {
  const severity =
    typeof d.severity === 'number'
      ? DIAGNOSTIC_SEVERITIES[d.severity]
      : undefined;
  return isNotNil(severity) ? `[${severity}] ` : '';
}

/** Numbered `0: title` lines, appending ` (kind)` when a kind is reported. */
export function formatCodeActions(actions: readonly CodeAction[]): string {
  const lines: string[] = [];
  actions.forEach((action, index) => {
    const kind = isNonEmptyString(action.kind) ? ` (${action.kind})` : '';
    lines.push(`${index}: ${action.title}${kind}`);
  });

  return isNonEmptyArray(lines)
    ? lines.join('\n')
    : 'No code actions available.';
}

/**
 * Applies the `edit` of the selected code action, or explains why the action
 * cannot be applied when it only carries a command.
 */
function applyCodeAction(
  actions: readonly CodeAction[],
  actionIndex: number,
  cwd: FilePath
): Result<string> {
  const action = actions[actionIndex];
  if (isNil(action)) {
    return Result.Error(
      `Code action index ${actionIndex} is out of range (${actions.length} actions available)`
    );
  }

  const title = action.title;
  if (isNotNil(action.edit)) {
    return Result.Ok(applyWorkspaceEditToFiles(action.edit, cwd));
  }
  if (isNotNil(action.command)) {
    return Result.Error(
      `Code action "${title}" requires command execution, which is not supported`
    );
  }
  return Result.Error(`Code action "${title}" has no edits to apply`);
}

/** Applies a `WorkspaceEdit` to disk and summarizes it with abbreviated paths. */
function applyWorkspaceEditToFiles(edit: WorkspaceEdit, cwd: FilePath): string {
  const applied = applyWorkspaceEdit(edit, readTextAt(cwd), writeTextAt(cwd));
  return formatAppliedEdits(applied, cwd);
}

function formatAppliedEdits(applied: AppliedEdit[], cwd: FilePath): string {
  if (isEmptyArray(applied)) return 'No changes to apply.';

  return applied
    .map(
      ({ uri, editCount }) =>
        `${displayPath(locationPath(uri, cwd), cwd)}: ${editCount} edit${
          editCount === 1 ? '' : 's'
        }`
    )
    .join('\n');
}

function readTextAt(cwd: FilePath): (uri: string) => string {
  return uri => readFileSync(locationPath(uri, cwd), 'utf8');
}

function writeTextAt(cwd: FilePath): (uri: string, text: string) => void {
  return (uri, text) => writeFileSync(locationPath(uri, cwd), text, 'utf8');
}

function makeToolOutput(action: LspAction, filePath: string, output: string) {
  return Result.Ok({
    data: { output },
    context: { action, filePath },
  });
}

function formatCall({
  action,
  filePath,
  line,
  character,
  newName,
}: LspInput): string {
  const position =
    isNotNil(line) && isNotNil(character) ? `:${line}:${character}` : '';
  const rename =
    action === LspAction.RENAME && isNonEmptyString(newName)
      ? ` → ${newName}`
      : '';
  return `Code \`${action}\` \`${filePath}\`${position}${rename}`;
}

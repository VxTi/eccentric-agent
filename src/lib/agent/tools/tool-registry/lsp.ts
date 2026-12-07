import { isNil, isNotNil, isNonEmptyString } from '@vxti/typed';
import { isString } from 'lodash-es';
import { readFile } from 'node:fs/promises';
import { extname, isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as z from 'zod';
import { Result } from '@/utils';
import {
  failureReason,
  isMethodNotFound,
  TYPESCRIPT_SERVER_NAME,
  type Diagnostic,
  type LanguageServer,
} from '../../lsp';
import { createTool } from '../tool-definition';

export const lsp = createTool({
  internalName: 'lsp',
  name: 'Code',
  description:
    'Queries language servers for code intelligence about a single file:' +
    ' diagnostics (type and lint errors), hover (type and symbol information at a' +
    ' position), definition, references, and documentSymbol (a structural outline' +
    ' of the file). Prefer this over reading an entire file whenever you need to' +
    ' know what a symbol is, where it is defined or used, or whether the file' +
    ' compiles — one targeted query answers that without scanning the whole file.' +
    ' Auto-activates the TypeScript language server on first use; line and' +
    ' character positions are 1-based.',

  get inputSchema() {
    return inputSchema;
  },
  get outputSchema() {
    return outputSchema;
  },

  async handle({ input, signal, agent }) {
    const { action, filePath } = input;
    const absolutePath = isAbsolute(filePath)
      ? filePath
      : join(agent.cwd, filePath);

    let server = agent.lspRegistry.activeServer(TYPESCRIPT_SERVER_NAME);
    if (!server.hasValue) {
      try {
        await agent.activateLspServer(TYPESCRIPT_SERVER_NAME);
        server = agent.lspRegistry.activeServer(TYPESCRIPT_SERVER_NAME);
      } catch (err) {
        return Result.Error(failureReason(err));
      }
    }
    if (!server.hasValue) {
      return Result.Error(
        'Language server "typescript" could not be activated'
      );
    }
    const languageServer: LanguageServer = server.value();

    try {
      const { line, character } = input;
      const position = toLspPosition(line, character);
      if (POSITIONAL_ACTIONS.has(action) && isNil(position)) {
        return Result.Error(
          `action "${action}" requires "line" and "character"`
        );
      }

      const text = await readFile(absolutePath, 'utf8');
      const uri = fileUri(absolutePath);
      languageServer.syncDocument(uri, languageIdFor(absolutePath), text);

      switch (action) {
        case LspAction.HOVER:
        case LspAction.DEFINITION:
        case LspAction.REFERENCES: {
          const params: Record<string, unknown> = {
            textDocument: { uri },
            position,
          };
          if (action === LspAction.REFERENCES) {
            params.context = { includeDeclaration: true };
          }

          const result = await languageServer.request(
            `textDocument/${action}`,
            params,
            signal
          );
          const output =
            action === LspAction.HOVER
              ? formatHover(result)
              : formatLocations(result, agent.cwd);
          return Result.Ok({
            data: { output },
            context: { action, filePath: absolutePath },
          });
        }

        case LspAction.DOCUMENT_SYMBOL: {
          const result = await languageServer.request(
            'textDocument/documentSymbol',
            { textDocument: { uri } },
            signal
          );
          return Result.Ok({
            data: { output: formatSymbols(result) },
            context: { action, filePath: absolutePath },
          });
        }

        case LspAction.DIAGNOSTICS: {
          const pulled = await pullDiagnostics(languageServer, uri, signal);
          const diagnostics =
            pulled ?? (await languageServer.waitForDiagnostics(uri));

          if (diagnostics.length === 0) {
            return Result.Ok({
              data: { output: 'No diagnostics reported.' },
              context: { action, filePath: absolutePath },
            });
          }

          const output = diagnostics
            .map(d => `${severityTag(d)}${formatDiagnostic(d, absolutePath)}`)
            .join('\n');
          return Result.Ok({
            data: { output },
            context: { action, filePath: absolutePath },
          });
        }
      }
    } catch (err) {
      return Result.Error(failureReason(err));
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
}

const inputSchema = z.object({
  action: z
    .enum(LspAction)
    .describe(
      'The language-server query to run: `diagnostics` lists the file problems,' +
        ' `hover` shows type/symbol information at a position, `definition` finds' +
        " where the symbol at a position is defined, `references` lists the symbol's" +
        ' usages, and `documentSymbol` outlines the file.'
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
      '1-based line number; REQUIRED for hover, definition and references'
    ),
  character: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe('1-based column; REQUIRED for hover, definition and references'),
});

const outputSchema = z.object({
  output: z.string().describe('Formatted query result'),
});

type LspInput = z.infer<typeof inputSchema>;
const POSITIONAL_ACTIONS: ReadonlySet<LspAction> = new Set([
  LspAction.HOVER,
  LspAction.DEFINITION,
  LspAction.REFERENCES,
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

/** The LSP `languageId` a file path maps to. */
export function languageIdFor(filePath: string): string {
  switch (extname(filePath).toLowerCase()) {
    case '.ts':
      return 'typescript';
    case '.tsx':
      return 'typescriptreact';
    case '.js':
    case '.mjs':
    case '.cjs':
      return 'javascript';
    case '.jsx':
      return 'javascriptreact';
    default:
      return 'plaintext';
  }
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
export function formatHover(result: unknown): string {
  const contents = isRecord(result) ? result.contents : undefined;
  if (isNil(contents)) return 'No hover information.';

  const parts = Array.isArray(contents) ? contents : [contents];
  const text = parts.map(hoverPartToText).join('\n\n');

  return isNonEmptyString(text) ? text : 'No hover information.';
}

function hoverPartToText(part: unknown): string {
  if (isString(part)) return part;
  if (!isRecord(part) || !isString(part.value)) return '';

  if (isString(part.language)) {
    return `\`\`\`${part.language}\n${part.value}\n\`\`\``;
  }
  return part.value;
}

/**
 * Normalizes a definition or references result — a `Location`, a `Location[]`,
 * a `LocationLink[]`, or null — into a deduplicated list of `path:line:col`
 * rows with absolute paths and 1-based positions.
 */
export function formatLocations(result: unknown, cwd: string): string {
  const labels: string[] = [];
  const seen = new Set<string>();

  for (const { uri, range } of locationEntries(result)) {
    const label = `${locationPath(uri, cwd)}:${range.start.line + 1}:${range.start.character + 1}`;
    if (seen.has(label)) continue;
    seen.add(label);
    labels.push(label);
  }

  return labels.length > 0 ? labels.join('\n') : 'No results found.';
}

interface LocationEntry {
  uri: string;
  range: { start: { line: number; character: number } };
}

/** Accepts `Location`, `LocationLink`, arrays of either, or null. */
function locationEntries(result: unknown): LocationEntry[] {
  const candidates = Array.isArray(result) ? result : [result];

  const entries: LocationEntry[] = [];
  for (const candidate of candidates) {
    const entry = asLocationEntry(candidate);
    if (isNotNil(entry)) entries.push(entry);
  }
  return entries;
}

function asLocationEntry(value: unknown): LocationEntry | undefined {
  if (!isRecord(value)) return undefined;

  const uri = isString(value.uri)
    ? value.uri
    : isString(value.targetUri)
      ? value.targetUri
      : undefined;
  if (isNil(uri)) return undefined;

  const range = isRecord(value.range)
    ? value.range
    : isRecord(value.targetRange)
      ? value.targetRange
      : undefined;
  const start =
    isNotNil(range) && isRecord(range.start) ? range.start : undefined;
  if (
    isNil(start) ||
    typeof start.line !== 'number' ||
    typeof start.character !== 'number'
  ) {
    return undefined;
  }

  return {
    uri,
    range: { start: { line: start.line, character: start.character } },
  };
}

/** A location URI as an absolute filesystem path, anchored at `cwd` if needed. */
function locationPath(uri: string, cwd: string): string {
  const withoutScheme = uri.startsWith('file://')
    ? uri.slice('file://'.length)
    : uri;
  return isAbsolute(withoutScheme) ? withoutScheme : join(cwd, withoutScheme);
}

/**
 * Normalizes a document-symbol result into a flattened outline. Hierarchical
 * `DocumentSymbol[]` entries are indented by nesting depth; flat
 * `SymbolInformation[]` entries render as-is. Each line is `name (kindName)`.
 */
export function formatSymbols(result: unknown): string {
  const symbols = Array.isArray(result) ? result : [];
  if (symbols.length === 0) return 'No symbols found.';

  const lines: string[] = [];
  const walk = (entries: readonly unknown[], depth: number): void => {
    for (const entry of entries) {
      if (!isRecord(entry) || !isString(entry.name)) continue;

      const kind = symbolKindName(entry.kind);
      lines.push(`${'  '.repeat(depth)}${entry.name} (${kind})`);
      if (Array.isArray(entry.children)) walk(entry.children, depth + 1);
    }
  };
  walk(symbols, 0);

  return lines.length > 0 ? lines.join('\n') : 'No symbols found.';
}

function symbolKindName(kind: unknown): string {
  return typeof kind === 'number' ? (SYMBOL_KINDS[kind] ?? 'Symbol') : 'Symbol';
}

/** The usable diagnostics of a `textDocument/diagnostic` report, if any. */
function usableDiagnostics(report: unknown): Diagnostic[] | undefined {
  if (!isRecord(report) || !Array.isArray(report.items)) return undefined;
  return report.items.filter(isDiagnostic);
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
    return usableDiagnostics(report);
  } catch (err) {
    if (!isMethodNotFound(err)) throw err;
    return undefined;
  }
}

function isDiagnostic(value: unknown): value is Diagnostic {
  return (
    isRecord(value) &&
    isRecord(value.range) &&
    isRecord(value.range.start) &&
    typeof value.range.start.line === 'number' &&
    typeof value.range.start.character === 'number' &&
    typeof value.message === 'string'
  );
}

/** `[Error] `-style tag for a diagnostic, empty when no severity is reported. */
function severityTag(d: Diagnostic): string {
  const severity =
    typeof d.severity === 'number'
      ? DIAGNOSTIC_SEVERITIES[d.severity]
      : undefined;
  return isNotNil(severity) ? `[${severity}] ` : '';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function formatCall({ action, filePath, line, character }: LspInput): string {
  const position =
    isNotNil(line) && isNotNil(character) ? `:${line}:${character}` : '';
  return `Code \`${action}\` \`${filePath}\`${position}`;
}

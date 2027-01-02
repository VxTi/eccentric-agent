// Deep import: keeps the __testutils__ barrel (agent/emitters chain) out of
import { mockAgent, mockSession } from '../../__testutils__';
import {
  mockToolContext,
  mockToolHostContext,
} from '../../__testutils__/tool-fixtures';
import { getLanguageIdFromPath } from '../../lsp';
import { mockFilePath, optional, TEST_CWD } from '@eccentric-agent/utils';
import {
  mockFs,
  resetMockFs,
} from '@eccentric-agent/utils/__testutils__/mock-fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fileUri,
  formatCompletions,
  formatDiagnostic,
  formatHover,
  formatLocations,
  formatSignatureHelp,
  formatSymbols,
  lsp,
  toLspPosition,
  type LspInput,
  LspAction,
} from './lsp';
import { applyTextEdits, applyWorkspaceEdit } from './lsp-edits';

const FIXTURE_DIR = mockFilePath(TEST_CWD, '/lsp-test');
const FILE_PATH = mockFilePath(FIXTURE_DIR, '/src/sample.ts');
// Abbreviated form of FILE_PATH relative to the project root FIXTURE_DIR.
const DISPLAY_FILE_PATH = '<project>/src/sample.ts';
const SOURCE = 'const alpha = 1;\nconst beta = alpha;\n';
const URI = `file://${FILE_PATH}`;

const signal = new AbortController().signal;

interface MockServer {
  syncDocument: ReturnType<typeof vi.fn>;
  request: ReturnType<typeof vi.fn>;
  waitForDiagnostics: ReturnType<typeof vi.fn>;
}

const server: MockServer = {
  syncDocument: vi.fn(),
  request: vi.fn(),
  waitForDiagnostics: vi.fn(),
};

const activeServer = vi.fn();
const activateLspServer = vi.fn();
const resolveLspServer = vi.fn();

const session = mockSession();
const toolContext = mockToolContext({
  agent: mockAgent({ cwd: FIXTURE_DIR }),
  host: mockToolHostContext(session, {
    getActiveLspServer: activeServer,
    activateLspServer,
    resolveLspServer,
  }),
  signal,
});

function run(input: LspInput) {
  return lsp.handle({ input, toolContext });
}

const locationOf = (line: number, character: number) => ({
  uri: URI,
  range: {
    start: { line, character },
    end: { line, character },
  },
});

const edit = (range: [number, number, number, number], newText: string) => ({
  range: {
    start: { line: range[0], character: range[1] },
    end: { line: range[2], character: range[3] },
  },
  newText,
});

beforeEach(() => {
  resetMockFs();
  activeServer.mockReset();
  activateLspServer.mockReset();
  resolveLspServer.mockReset();
  server.syncDocument.mockReset();
  server.request.mockReset();
  server.waitForDiagnostics.mockReset();

  mockFs.files.set(FILE_PATH, SOURCE);
  activeServer.mockReturnValue(optional(server));
  resolveLspServer.mockResolvedValue(optional('typescript'));
});

describe('pure helpers', () => {
  describe('toLspPosition', () => {
    it('converts 1-based coordinates to the 0-based position LSP expects', () => {
      expect(toLspPosition(3, 5)).toEqual({ line: 2, character: 4 });
      expect(toLspPosition(1, 1)).toEqual({ line: 0, character: 0 });
    });

    it('is undefined when either coordinate is missing', () => {
      expect(toLspPosition(undefined, 5)).toBeUndefined();
      expect(toLspPosition(3, undefined)).toBeUndefined();
      expect(toLspPosition()).toBeUndefined();
    });
  });

  describe('languageIdFor', () => {
    it('maps the known extensions to their LSP language ids', () => {
      expect(getLanguageIdFromPath('a.ts')).toBe('typescript');
      expect(getLanguageIdFromPath('a.tsx')).toBe('typescriptreact');
      expect(getLanguageIdFromPath('a.js')).toBe('javascript');
      expect(getLanguageIdFromPath('a.mjs')).toBe('javascript');
      expect(getLanguageIdFromPath('a.cjs')).toBe('javascript');
      expect(getLanguageIdFromPath('a.jsx')).toBe('javascriptreact');
    });

    it('falls back to plaintext for unknown extensions', () => {
      expect(getLanguageIdFromPath('a')).toBe('plaintext');
    });
  });

  describe('fileUri', () => {
    it('prefixes absolute paths with the file scheme', () => {
      expect(fileUri('/a/b.ts')).toBe('file:///a/b.ts');
    });

    it('percent-encodes characters that are invalid in URIs', () => {
      expect(fileUri('/my dir/a#b.ts')).toBe('file:///my%20dir/a%23b.ts');
    });
  });

  describe('formatLocations', () => {
    it('renders a single Location as an abbreviated path:line:col with 1-based numbers', () => {
      expect(formatLocations(locationOf(1, 2), FIXTURE_DIR)).toBe(
        `${DISPLAY_FILE_PATH}:2:3`
      );
    });

    it('renders an array of Locations, one per line', () => {
      const result = [
        locationOf(0, 0),
        {
          uri: 'file:///other.ts',
          range: {
            start: { line: 4, character: 9 },
            end: { line: 4, character: 9 },
          },
        },
      ];
      expect(formatLocations(result, FIXTURE_DIR)).toBe(
        `${DISPLAY_FILE_PATH}:1:1\n/other.ts:5:10`
      );
    });

    it('deduplicates repeated locations', () => {
      expect(
        formatLocations([locationOf(1, 2), locationOf(1, 2)], FIXTURE_DIR)
      ).toBe(`${DISPLAY_FILE_PATH}:2:3`);
    });

    it('accepts LocationLink[] via their target fields', () => {
      expect(
        formatLocations(
          [
            {
              targetUri: URI,
              targetRange: {
                start: { line: 3, character: 0 },
                end: { line: 3, character: 0 },
              },
            },
          ],
          FIXTURE_DIR
        )
      ).toBe(`${DISPLAY_FILE_PATH}:4:1`);
    });

    it('reports no results for null', () => {
      expect(formatLocations(null, FIXTURE_DIR)).toBe('No results found.');
    });
  });

  describe('formatHover', () => {
    it('unwraps MarkupContent to its value', () => {
      expect(
        formatHover({ contents: { kind: 'markdown', value: '# Hi' } })
      ).toBe('# Hi');
    });

    it('passes a plain string through', () => {
      expect(formatHover({ contents: 'plain hover' })).toBe('plain hover');
    });

    it('renders { language, value } pairs as fenced code, in order', () => {
      expect(
        formatHover({ contents: [{ language: 'ts', value: 'foo' }, 'tail'] })
      ).toBe('```ts\nfoo\n```\n\ntail');
    });

    it('reports no hover information when the result is empty', () => {
      expect(formatHover(null)).toBe('No hover information.');
      expect(formatHover({ contents: [] })).toBe('No hover information.');
    });
  });

  describe('formatDiagnostic', () => {
    const diagnostic = {
      range: {
        start: { line: 2, character: 4 },
        end: { line: 2, character: 9 },
      },
      message: "'x' is declared but never used.",
    };

    it('renders path:line:col with 1-based numbers and the message', () => {
      expect(formatDiagnostic(diagnostic, FILE_PATH)).toBe(
        `${FILE_PATH}:3:5  'x' is declared but never used.`
      );
    });

    it('appends the source when present', () => {
      expect(formatDiagnostic({ ...diagnostic, source: 'ts' }, FILE_PATH)).toBe(
        `${FILE_PATH}:3:5  'x' is declared but never used.  [ts]`
      );
    });
  });

  describe('formatSymbols', () => {
    it('flattens hierarchical DocumentSymbols with indentation', () => {
      const result = [
        {
          name: 'Greeter',
          kind: 5,
          range: { start: { line: 0, character: 0 } },
          children: [
            {
              name: 'greet',
              kind: 6,
              range: { start: { line: 1, character: 2 } },
            },
          ],
        },
      ];
      expect(formatSymbols(result)).toBe('Greeter (Class)\n  greet (Method)');
    });

    it('renders flat SymbolInformation entries unindented', () => {
      const result = [
        {
          name: 'beta',
          kind: 13,
          location: { uri: URI, range: { start: { line: 1, character: 6 } } },
        },
      ];
      expect(formatSymbols(result)).toBe('beta (Variable)');
    });

    it('reports no symbols for an empty result', () => {
      expect(formatSymbols([])).toBe('No symbols found.');
      expect(formatSymbols(null)).toBe('No symbols found.');
    });
  });

  describe('formatCompletions', () => {
    it('renders a CompletionList and a bare item array', () => {
      expect(
        formatCompletions({
          items: [{ label: 'alpha' }, { label: 'beta', detail: 'number' }],
        })
      ).toBe('alpha\nbeta (number)');
      expect(formatCompletions([{ label: 'alpha', detail: '' }])).toBe('alpha');
    });

    it('reports no completions when the result is empty', () => {
      expect(formatCompletions([])).toBe('No completions.');
      expect(formatCompletions({ items: [] })).toBe('No completions.');
      expect(formatCompletions(null)).toBe('No completions.');
    });
  });

  describe('formatSignatureHelp', () => {
    it('marks the active signature, defaulting to the first', () => {
      const signatures = [
        { label: 'pick(a: number): number' },
        { label: 'pick(a: number, b: number): number' },
      ];

      expect(formatSignatureHelp({ signatures, activeSignature: 1 })).toBe(
        'pick(a: number): number\n* pick(a: number, b: number): number'
      );
      expect(formatSignatureHelp({ signatures })).toBe(
        '* pick(a: number): number\npick(a: number, b: number): number'
      );
    });

    it('reports no signature help when the result is empty', () => {
      expect(formatSignatureHelp({ signatures: [] })).toBe(
        'No signature help.'
      );
      expect(formatSignatureHelp(null)).toBe('No signature help.');
    });
  });
});

describe('applyTextEdits', () => {
  it('replaces the covered range', () => {
    expect(applyTextEdits('hello world', [edit([0, 6, 0, 11], 'there')])).toBe(
      'hello there'
    );
  });

  it('inserts at an empty range', () => {
    expect(applyTextEdits('hello world', [edit([0, 5, 0, 5], ',')])).toBe(
      'hello, world'
    );
  });

  it('deletes the covered range', () => {
    expect(applyTextEdits('hello world', [edit([0, 5, 0, 11], '')])).toBe(
      'hello'
    );
  });

  it('replaces across multiple lines', () => {
    expect(applyTextEdits('aa\nbb\ncc', [edit([0, 1, 2, 1], 'X')])).toBe('aXc');
  });

  it('clamps out-of-bounds positions to the text bounds', () => {
    expect(applyTextEdits('abc', [edit([9, 0, 9, 0], 'X')])).toBe('Xabc');
    expect(applyTextEdits('abc', [edit([0, 99, 0, 99], 'X')])).toBe('abcX');
  });

  it('applies edits given out of document order', () => {
    expect(
      applyTextEdits('ab', [edit([0, 1, 0, 1], '2'), edit([0, 0, 0, 0], '1')])
    ).toBe('1a2b');
  });

  it('applies later edits first at equal start offsets', () => {
    expect(
      applyTextEdits('x', [edit([0, 0, 0, 0], 'A'), edit([0, 0, 0, 0], 'B')])
    ).toBe('ABx');
  });
});

describe('applyWorkspaceEdit', () => {
  it('applies every entry of the changes map and reports the touched uris', () => {
    const writes: string[] = [];
    const applied = applyWorkspaceEdit(
      {
        changes: {
          'file:///a.ts': [edit([0, 0, 0, 1], 'X')],
          'file:///b.ts': [edit([0, 0, 0, 1], 'Y'), edit([0, 2, 0, 3], 'Z')],
        },
      },
      uri => (uri === 'file:///a.ts' ? 'aaaa' : 'bbbb'),
      (uri, text) => writes.push(`${uri}=${text}`)
    );

    expect(applied).toEqual([
      { uri: 'file:///a.ts', editCount: 1 },
      { uri: 'file:///b.ts', editCount: 2 },
    ]);
    expect(writes).toEqual(['file:///a.ts=Xaaa', 'file:///b.ts=YbZb']);
  });

  it('applies documentChanges entries', () => {
    const writes: string[] = [];
    const applied = applyWorkspaceEdit(
      {
        documentChanges: [
          {
            textDocument: { uri: 'file:///a.ts' },
            edits: [edit([0, 0, 0, 1], 'X')],
          },
        ],
      },
      () => 'aaaa',
      (uri, text) => writes.push(`${uri}=${text}`)
    );

    expect(applied).toEqual([{ uri: 'file:///a.ts', editCount: 1 }]);
    expect(writes).toEqual(['file:///a.ts=Xaaa']);
  });

  it('merges edits for a uri listed in both changes and documentChanges', () => {
    const writes: string[] = [];
    const applied = applyWorkspaceEdit(
      {
        changes: { 'file:///a.ts': [edit([0, 1, 0, 2], 'X')] },
        documentChanges: [
          {
            textDocument: { uri: 'file:///a.ts' },
            edits: [edit([0, 0, 0, 1], 'Y')],
          },
        ],
      },
      () => 'abc',
      (uri, text) => writes.push(`${uri}=${text}`)
    );

    expect(applied).toEqual([{ uri: 'file:///a.ts', editCount: 2 }]);
    expect(writes).toEqual(['file:///a.ts=YXc']);
  });

  it('returns no applied edits when the edit has no changes', () => {
    const writes = vi.fn();
    const read = vi.fn(() => 'abc');

    expect(applyWorkspaceEdit({}, read, writes)).toEqual([]);
    expect(writes).not.toHaveBeenCalled();
  });
});

describe('lsp handle', () => {
  it('syncs the file and queries hover with a 0-based position', async () => {
    server.request.mockResolvedValue({
      contents: { kind: 'markdown', value: 'const alpha: 1' },
    });

    const result = await run({
      action: LspAction.HOVER,
      filePath: 'src/sample.ts',
      line: 1,
      character: 7,
    });

    expect(result.ok).toBe(true);
    expect(result.data?.data.output).toBe('const alpha: 1');

    expect(server.syncDocument).toHaveBeenCalledWith(URI, 'typescript', SOURCE);
    expect(server.request).toHaveBeenCalledWith(
      'textDocument/hover',
      { textDocument: { uri: URI }, position: { line: 0, character: 6 } },
      signal
    );
  });

  it('sends the references context and formats returned locations', async () => {
    server.request.mockResolvedValue([locationOf(1, 12)]);

    const result = await run({
      action: LspAction.REFERENCES,
      filePath: FILE_PATH,
      line: 2,
      character: 13,
    });

    expect(result.ok).toBe(true);
    expect(result.data?.data.output).toBe(`${DISPLAY_FILE_PATH}:2:13`);

    expect(server.request).toHaveBeenCalledWith(
      'textDocument/references',
      {
        textDocument: { uri: URI },
        position: { line: 1, character: 12 },
        context: { includeDeclaration: true },
      },
      signal
    );
  });

  it('queries definition with a 0-based position and formats a Location result', async () => {
    server.request.mockResolvedValue(locationOf(0, 6));

    const result = await run({
      action: LspAction.DEFINITION,
      filePath: FILE_PATH,
      line: 2,
      character: 7,
    });

    expect(result.ok).toBe(true);
    expect(result.data?.data.output).toBe(`${DISPLAY_FILE_PATH}:1:7`);

    expect(server.request).toHaveBeenCalledWith(
      'textDocument/definition',
      { textDocument: { uri: URI }, position: { line: 1, character: 6 } },
      signal
    );
  });

  it('queries document symbols with only the text document', async () => {
    server.request.mockResolvedValue([
      { name: 'alpha', kind: 13, range: { start: { line: 0, character: 6 } } },
    ]);

    const result = await run({
      action: LspAction.DOCUMENT_SYMBOL,
      filePath: FILE_PATH,
    });

    expect(result.ok).toBe(true);
    expect(result.data?.data.output).toBe('alpha (Variable)');

    expect(server.request).toHaveBeenCalledWith(
      'textDocument/documentSymbol',
      { textDocument: { uri: URI } },
      signal
    );
  });

  it('fails positional actions without line/character and sends no request', async () => {
    const result = await run({ action: LspAction.HOVER, filePath: FILE_PATH });

    expect(result.ok).toBe(false);
    expect(result.error).toBe('action "hover" requires "line" and "character"');
    expect(server.request).not.toHaveBeenCalled();
  });

  it('auto-activates the TypeScript server when none is active', async () => {
    activeServer
      .mockReturnValueOnce(optional())
      .mockReturnValue(optional(server));
    activateLspServer.mockResolvedValue(undefined);
    server.request.mockResolvedValue({ contents: 'hovered' });

    const result = await run({
      action: LspAction.HOVER,
      filePath: FILE_PATH,
      line: 1,
      character: 1,
    });

    expect(resolveLspServer).toHaveBeenCalledWith(FILE_PATH);
    expect(activateLspServer).toHaveBeenCalledWith('typescript');
    expect(result.ok).toBe(true);
  });

  it('errors without activating when no server resolves for the file', async () => {
    resolveLspServer.mockResolvedValue(optional());

    const result = await run({
      action: LspAction.HOVER,
      filePath: FILE_PATH,
      line: 1,
      character: 1,
    });

    expect(result.ok).toBe(false);
    expect(result.error).toBe(
      'No language server available for typescript files'
    );
    expect(activateLspServer).not.toHaveBeenCalled();
  });

  it('activates the server resolved for a Python file and syncs it as python', async () => {
    const pythonPath = `${FIXTURE_DIR}/src/sample.py`;
    mockFs.files.set(pythonPath, 'alpha = 1\n');
    resolveLspServer.mockResolvedValue(optional('pyright'));
    activeServer
      .mockReturnValueOnce(optional())
      .mockReturnValue(optional(server));
    activateLspServer.mockResolvedValue(undefined);
    server.request.mockResolvedValue({ contents: 'hovered' });

    const result = await run({
      action: LspAction.HOVER,
      filePath: pythonPath,
      line: 1,
      character: 1,
    });

    expect(activateLspServer).toHaveBeenCalledWith('pyright');
    expect(server.syncDocument).toHaveBeenCalledWith(
      `file://${pythonPath}`,
      'python',
      'alpha = 1\n'
    );
    expect(result.ok).toBe(true);
  });

  it('turns an activation failure into an error result', async () => {
    activeServer.mockReturnValue(optional());
    activateLspServer.mockRejectedValue(new Error('tsserver not found'));

    const result = await run({
      action: LspAction.HOVER,
      filePath: FILE_PATH,
      line: 1,
      character: 1,
    });

    expect(result.ok).toBe(false);
    expect(result.error).toBe('tsserver not found');
  });

  it('fails when the server stays inactive after activation', async () => {
    activeServer.mockReturnValue(optional());
    activateLspServer.mockResolvedValue(undefined);

    const result = await run({
      action: LspAction.HOVER,
      filePath: FILE_PATH,
      line: 1,
      character: 1,
    });

    expect(result.ok).toBe(false);
    expect(result.error).toBe(
      'Language server "typescript" could not be activated'
    );
  });

  it('turns a rejected request into an error result carrying the reason', async () => {
    server.request.mockRejectedValue(new Error('request timed out'));

    const result = await run({
      action: LspAction.HOVER,
      filePath: FILE_PATH,
      line: 1,
      character: 1,
    });

    expect(result.ok).toBe(false);
    expect(result.error).toBe('request timed out');
  });

  it('prefers pulled diagnostics and skips the push fallback', async () => {
    server.request.mockResolvedValue({
      items: [
        {
          range: { start: { line: 0, character: 0 } },
          severity: 1,
          message: 'Type error',
          source: 'ts',
        },
      ],
    });

    const result = await run({
      action: LspAction.DIAGNOSTICS,
      filePath: FILE_PATH,
    });

    expect(result.ok).toBe(true);
    expect(result.data?.data.output).toBe(
      `[Error] ${DISPLAY_FILE_PATH}:1:1  Type error  [ts]`
    );
    expect(server.waitForDiagnostics).not.toHaveBeenCalled();
  });

  it('falls back to waiting for pushed diagnostics when the pull is empty', async () => {
    server.request.mockResolvedValue(null);
    server.waitForDiagnostics.mockResolvedValue([
      {
        range: { start: { line: 1, character: 2 } },
        message: 'Another error',
      },
    ]);

    const result = await run({
      action: LspAction.DIAGNOSTICS,
      filePath: FILE_PATH,
    });

    expect(result.ok).toBe(true);
    expect(result.data?.data.output).toBe(
      `${DISPLAY_FILE_PATH}:2:3  Another error`
    );

    expect(server.waitForDiagnostics).toHaveBeenCalledWith(URI);
  });

  it('falls back to pushed diagnostics when the pull is not supported', async () => {
    server.request.mockRejectedValue(
      Object.assign(
        new Error(
          'Language server "typescript" request failed (code -32601): Unhandled method textDocument/diagnostic'
        ),
        { code: -32601 }
      )
    );
    server.waitForDiagnostics.mockResolvedValue([
      {
        range: { start: { line: 0, character: 4 } },
        message: 'Push error',
      },
    ]);

    const result = await run({
      action: LspAction.DIAGNOSTICS,
      filePath: FILE_PATH,
    });

    expect(result.ok).toBe(true);
    expect(result.data?.data.output).toBe(
      `${DISPLAY_FILE_PATH}:1:5  Push error`
    );
    expect(server.waitForDiagnostics).toHaveBeenCalledWith(URI);
  });

  it('propagates pull failures other than "method not found"', async () => {
    server.request.mockRejectedValue(new Error('request timed out'));
    server.waitForDiagnostics.mockResolvedValue([]);

    const result = await run({
      action: LspAction.DIAGNOSTICS,
      filePath: FILE_PATH,
    });

    expect(result.ok).toBe(false);
    expect(result.error).toBe('request timed out');
    expect(server.waitForDiagnostics).not.toHaveBeenCalled();
  });

  it('reports no diagnostics when both the pull and the push are empty', async () => {
    server.request.mockResolvedValue(null);
    server.waitForDiagnostics.mockResolvedValue([]);

    const result = await run({
      action: LspAction.DIAGNOSTICS,
      filePath: FILE_PATH,
    });

    expect(result.ok).toBe(true);
    expect(result.data?.data.output).toBe('No diagnostics reported.');
  });

  it('queries implementation, typeDefinition and declaration like definition', async () => {
    server.request.mockResolvedValue([locationOf(0, 6)]);

    const actions: LspAction[] = [
      LspAction.IMPLEMENTATION,
      LspAction.TYPE_DEFINITION,
      LspAction.DECLARATION,
    ];

    for (const [index, action] of actions.entries()) {
      const result = await run({
        action,
        filePath: FILE_PATH,
        line: 2,
        character: 7,
      });

      expect(result.ok).toBe(true);
      expect(result.data?.data.output).toBe(`${DISPLAY_FILE_PATH}:1:7`);

      expect(server.request).toHaveBeenNthCalledWith(
        index + 1,
        `textDocument/${action}`,
        { textDocument: { uri: URI }, position: { line: 1, character: 6 } },
        signal
      );
    }
  });

  it('formats completions from a CompletionList', async () => {
    server.request.mockResolvedValue({
      items: [{ label: 'alpha' }, { label: 'beta', detail: 'number' }],
    });

    const result = await run({
      action: LspAction.COMPLETION,
      filePath: FILE_PATH,
      line: 1,
      character: 7,
    });

    expect(result.ok).toBe(true);
    expect(result.data?.data.output).toBe('alpha\nbeta (number)');

    expect(server.request).toHaveBeenCalledWith(
      'textDocument/completion',
      { textDocument: { uri: URI }, position: { line: 0, character: 6 } },
      signal
    );
  });

  it('marks the active signature in signature help', async () => {
    server.request.mockResolvedValue({
      activeSignature: 1,
      signatures: [
        { label: 'pick(a: number): number' },
        { label: 'pick(a: number, b: number): number' },
      ],
    });

    const result = await run({
      action: LspAction.SIGNATURE_HELP,
      filePath: FILE_PATH,
      line: 1,
      character: 7,
    });

    expect(result.ok).toBe(true);
    expect(result.data?.data.output).toBe(
      'pick(a: number): number\n* pick(a: number, b: number): number'
    );
  });

  it('renames across files and reports each file edit count', async () => {
    mockFs.files.set('/other.ts', 'other');
    server.request.mockResolvedValue({
      changes: {
        [URI]: [edit([0, 6, 0, 11], 'gamma')],
        'file:///other.ts': [edit([0, 0, 0, 5], 'gamma')],
      },
    });

    const result = await run({
      action: LspAction.RENAME,
      filePath: FILE_PATH,
      line: 1,
      character: 7,
      newName: 'gamma',
    });

    expect(result.ok).toBe(true);
    expect(result.data?.data.output).toBe(
      `${DISPLAY_FILE_PATH}: 1 edit\n/other.ts: 1 edit`
    );

    expect(mockFs.files.get(FILE_PATH)).toBe(
      'const gamma = 1;\nconst beta = alpha;\n'
    );
    expect(mockFs.files.get('/other.ts')).toBe('gamma');
  });

  it('errors when the server cannot rename at the position', async () => {
    server.request.mockResolvedValue(null);

    const result = await run({
      action: LspAction.RENAME,
      filePath: FILE_PATH,
      line: 1,
      character: 7,
      newName: 'gamma',
    });

    expect(result.ok).toBe(false);
    expect(result.error).toBe('Server cannot rename at this position');
  });

  it('fails rename without newName and sends no request', async () => {
    const result = await run({
      action: LspAction.RENAME,
      filePath: FILE_PATH,
      line: 1,
      character: 7,
    });

    expect(result.ok).toBe(false);
    expect(result.error).toBe('action "rename" requires "newName"');

    expect(server.request).not.toHaveBeenCalled();
  });

  it('fails rename without line/character like the other positional actions', async () => {
    const result = await run({
      action: LspAction.RENAME,
      filePath: FILE_PATH,
      newName: 'gamma',
    });

    expect(result.ok).toBe(false);
    expect(result.error).toBe(
      'action "rename" requires "line" and "character"'
    );

    expect(server.request).not.toHaveBeenCalled();
  });

  it('formats the file and writes the edits back', async () => {
    server.request.mockResolvedValue([edit([0, 0, 0, 5], 'let')]);

    const result = await run({ action: LspAction.FORMAT, filePath: FILE_PATH });

    expect(result.ok).toBe(true);
    expect(result.data?.data.output).toBe(
      `Formatted 1 edit in ${DISPLAY_FILE_PATH}`
    );
    expect(mockFs.files.get(FILE_PATH)).toBe(
      'let alpha = 1;\nconst beta = alpha;\n'
    );

    expect(server.request).toHaveBeenCalledWith(
      'textDocument/formatting',
      {
        textDocument: { uri: URI },
        options: { tabSize: 2, insertSpaces: true },
      },
      signal
    );
  });

  it('reports already formatted when the server sends no edits', async () => {
    server.request.mockResolvedValue(null);

    const result = await run({ action: LspAction.FORMAT, filePath: FILE_PATH });

    expect(result.ok).toBe(true);
    expect(result.data?.data.output).toBe('Already formatted.');
    expect(mockFs.files.get(FILE_PATH)).toBe(SOURCE);
  });

  it('lists code actions with their kinds', async () => {
    server.request.mockResolvedValue([
      { title: 'Add import', kind: 'quickfix' },
      { title: 'Extract function' },
    ]);

    const result = await run({
      action: LspAction.CODE_ACTION,
      filePath: FILE_PATH,
      line: 1,
      character: 7,
    });

    expect(result.ok).toBe(true);
    expect(result.data?.data.output).toBe(
      '0: Add import (quickfix)\n1: Extract function'
    );

    expect(server.request).toHaveBeenCalledWith(
      'textDocument/codeAction',
      {
        textDocument: { uri: URI },
        range: {
          start: { line: 0, character: 6 },
          end: { line: 0, character: 6 },
        },
        context: { diagnostics: [] },
      },
      signal
    );
  });

  it('reports no code actions when the server returns none', async () => {
    server.request.mockResolvedValue(null);

    const result = await run({
      action: LspAction.CODE_ACTION,
      filePath: FILE_PATH,
      line: 1,
      character: 7,
    });

    expect(result.ok).toBe(true);
    expect(result.data?.data.output).toBe('No code actions available.');
  });

  it('applies the selected code action edit', async () => {
    server.request.mockResolvedValue([
      {
        title: 'Extract constant',
        edit: { changes: { [URI]: [edit([0, 6, 0, 11], 'gamma')] } },
      },
    ]);

    const result = await run({
      action: LspAction.CODE_ACTION,
      filePath: FILE_PATH,
      line: 1,
      character: 7,
      actionIndex: 0,
    });

    expect(result.ok).toBe(true);
    expect(result.data?.data.output).toBe(`${DISPLAY_FILE_PATH}: 1 edit`);
    expect(mockFs.files.get(FILE_PATH)).toBe(
      'const gamma = 1;\nconst beta = alpha;\n'
    );
  });

  it('errors when the selected code action only has a command', async () => {
    server.request.mockResolvedValue([
      { title: 'Run tests', command: 'test.run' },
    ]);

    const result = await run({
      action: LspAction.CODE_ACTION,
      filePath: FILE_PATH,
      line: 1,
      character: 7,
      actionIndex: 0,
    });

    expect(result.ok).toBe(false);
    expect(result.error).toBe(
      'Code action "Run tests" requires command execution, which is not supported'
    );
  });

  it('errors when the selected code action index is out of range', async () => {
    server.request.mockResolvedValue([]);

    const result = await run({
      action: LspAction.CODE_ACTION,
      filePath: FILE_PATH,
      line: 1,
      character: 7,
      actionIndex: 3,
    });

    expect(result.ok).toBe(false);
    expect(result.error).toBe(
      'Code action index 3 is out of range (0 actions available)'
    );
  });
});

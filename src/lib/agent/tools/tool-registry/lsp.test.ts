import { NotifierChannel } from '../../../events/notifier';
import { type AgentBase } from '../../agent-base';
import { type LanguageServer } from '../../lsp';
import { optional } from '../../../optional';
import { type ToolChannelParams } from '../tool-definition';
import { fakeFs, resetFakeFs } from '@__testutils__/fake-fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fileUri,
  formatDiagnostic,
  formatHover,
  formatLocations,
  formatSymbols,
  languageIdFor,
  lsp,
  toLspPosition,
} from './lsp';

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const { fakeNodeFsPromisesModule } = await import('@__testutils__/fake-fs');
  return fakeNodeFsPromisesModule(actual);
});

vi.mock('fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('fs/promises')>();
  const { fakeNodeFsPromisesModule } = await import('@__testutils__/fake-fs');
  return fakeNodeFsPromisesModule(actual);
});

const FIXTURE_DIR = '/lsp-test';
const FILE_PATH = `${FIXTURE_DIR}/src/sample.ts`;
const SOURCE = 'const alpha = 1;\nconst beta = alpha;\n';
const URI = `file://${FILE_PATH}`;

const channel = new NotifierChannel<ToolChannelParams>('test', () => {});
const signal = new AbortController().signal;

interface FakeServer {
  syncDocument: ReturnType<typeof vi.fn>;
  request: ReturnType<typeof vi.fn>;
  waitForDiagnostics: ReturnType<typeof vi.fn>;
}

const server: FakeServer = {
  syncDocument: vi.fn(),
  request: vi.fn(),
  waitForDiagnostics: vi.fn(),
};

const activeServer = vi.fn();
const activateLspServer = vi.fn();

const agent = {
  cwd: FIXTURE_DIR,
  lspRegistry: { activeServer },
  activateLspServer,
} as unknown as AgentBase;

function run(input: Record<string, unknown>) {
  return lsp.handle({
    input: input as never,
    channel,
    signal,
    agent,
  });
}

const locationOf = (line: number, character: number) => ({
  uri: URI,
  range: { start: { line, character } },
});

beforeEach(() => {
  resetFakeFs();
  activeServer.mockReset();
  activateLspServer.mockReset();
  server.syncDocument.mockReset();
  server.request.mockReset();
  server.waitForDiagnostics.mockReset();

  fakeFs.files.set(FILE_PATH, SOURCE);
  activeServer.mockReturnValue(optional(server as unknown as LanguageServer));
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
      expect(languageIdFor('a.ts')).toBe('typescript');
      expect(languageIdFor('a.tsx')).toBe('typescriptreact');
      expect(languageIdFor('a.js')).toBe('javascript');
      expect(languageIdFor('a.mjs')).toBe('javascript');
      expect(languageIdFor('a.cjs')).toBe('javascript');
      expect(languageIdFor('a.jsx')).toBe('javascriptreact');
    });

    it('falls back to plaintext for unknown extensions', () => {
      expect(languageIdFor('a.md')).toBe('plaintext');
      expect(languageIdFor('a')).toBe('plaintext');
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
    it('renders a single Location as path:line:col with 1-based numbers', () => {
      expect(formatLocations(locationOf(1, 2), FIXTURE_DIR)).toBe(
        `${FILE_PATH}:2:3`
      );
    });

    it('renders an array of Locations, one per line', () => {
      const result = [
        locationOf(0, 0),
        {
          uri: 'file:///other.ts',
          range: { start: { line: 4, character: 9 } },
        },
      ];
      expect(formatLocations(result, FIXTURE_DIR)).toBe(
        `${FILE_PATH}:1:1\n/other.ts:5:10`
      );
    });

    it('deduplicates repeated locations', () => {
      expect(
        formatLocations([locationOf(1, 2), locationOf(1, 2)], FIXTURE_DIR)
      ).toBe(`${FILE_PATH}:2:3`);
    });

    it('accepts LocationLink[] via their target fields', () => {
      expect(
        formatLocations(
          [
            {
              targetUri: URI,
              targetRange: { start: { line: 3, character: 0 } },
            },
          ],
          FIXTURE_DIR
        )
      ).toBe(`${FILE_PATH}:4:1`);
    });

    it('reports no results for null', () => {
      expect(formatLocations(null, FIXTURE_DIR)).toBe('No results found.');
      expect(formatLocations(undefined, FIXTURE_DIR)).toBe('No results found.');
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
      expect(formatHover(undefined)).toBe('No hover information.');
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
});

describe('lsp handle', () => {
  it('syncs the file and queries hover with a 0-based position', async () => {
    server.request.mockResolvedValue({
      contents: { kind: 'markdown', value: 'const alpha: 1' },
    });

    const result = await run({
      action: 'hover',
      filePath: 'src/sample.ts',
      line: 1,
      character: 7,
    });

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data.data.output).toBe('const alpha: 1');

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
      action: 'references',
      filePath: FILE_PATH,
      line: 2,
      character: 13,
    });

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data.data.output).toBe(`${FILE_PATH}:2:13`);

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
      action: 'definition',
      filePath: FILE_PATH,
      line: 2,
      character: 7,
    });

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data.data.output).toBe(`${FILE_PATH}:1:7`);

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

    const result = await run({ action: 'documentSymbol', filePath: FILE_PATH });

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data.data.output).toBe('alpha (Variable)');

    expect(server.request).toHaveBeenCalledWith(
      'textDocument/documentSymbol',
      { textDocument: { uri: URI } },
      signal
    );
  });

  it('fails positional actions without line/character and sends no request', async () => {
    const result = await run({ action: 'hover', filePath: FILE_PATH });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBe(
        'action "hover" requires "line" and "character"'
      );
    }
    expect(server.request).not.toHaveBeenCalled();
  });

  it('auto-activates the TypeScript server when none is active', async () => {
    activeServer
      .mockReturnValueOnce(optional())
      .mockReturnValue(optional(server as unknown as LanguageServer));
    activateLspServer.mockResolvedValue(undefined);
    server.request.mockResolvedValue({ contents: 'hovered' });

    const result = await run({
      action: 'hover',
      filePath: FILE_PATH,
      line: 1,
      character: 1,
    });

    expect(activateLspServer).toHaveBeenCalledWith('typescript');
    expect(result.ok).toBe(true);
  });

  it('turns an activation failure into an error result', async () => {
    activeServer.mockReturnValue(optional());
    activateLspServer.mockRejectedValue(new Error('tsserver not found'));

    const result = await run({
      action: 'hover',
      filePath: FILE_PATH,
      line: 1,
      character: 1,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe('tsserver not found');
  });

  it('fails when the server stays inactive after activation', async () => {
    activeServer.mockReturnValue(optional());
    activateLspServer.mockResolvedValue(undefined);

    const result = await run({
      action: 'hover',
      filePath: FILE_PATH,
      line: 1,
      character: 1,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBe(
        'Language server "typescript" could not be activated'
      );
    }
  });

  it('turns a rejected request into an error result carrying the reason', async () => {
    server.request.mockRejectedValue(new Error('request timed out'));

    const result = await run({
      action: 'hover',
      filePath: FILE_PATH,
      line: 1,
      character: 1,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe('request timed out');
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

    const result = await run({ action: 'diagnostics', filePath: FILE_PATH });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.data.output).toBe(
        `[Error] ${FILE_PATH}:1:1  Type error  [ts]`
      );
    }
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

    const result = await run({ action: 'diagnostics', filePath: FILE_PATH });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.data.output).toBe(`${FILE_PATH}:2:3  Another error`);
    }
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

    const result = await run({ action: 'diagnostics', filePath: FILE_PATH });

    expect(result.ok).toBe(true);
    if (result.ok)
      expect(result.data.data.output).toBe(`${FILE_PATH}:1:5  Push error`);
    expect(server.waitForDiagnostics).toHaveBeenCalledWith(URI);
  });

  it('propagates pull failures other than "method not found"', async () => {
    server.request.mockRejectedValue(new Error('request timed out'));
    server.waitForDiagnostics.mockResolvedValue([]);

    const result = await run({ action: 'diagnostics', filePath: FILE_PATH });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe('request timed out');
    expect(server.waitForDiagnostics).not.toHaveBeenCalled();
  });

  it('reports no diagnostics when both the pull and the push are empty', async () => {
    server.request.mockResolvedValue(null);
    server.waitForDiagnostics.mockResolvedValue([]);

    const result = await run({ action: 'diagnostics', filePath: FILE_PATH });

    expect(result.ok).toBe(true);
    if (result.ok)
      expect(result.data.data.output).toBe('No diagnostics reported.');
  });
});

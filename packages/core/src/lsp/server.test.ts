import { describe, expect, it, vi } from 'vitest';
import {
  mockChildProcess,
  type MockChildProcess,
} from '../__testutils__/child-process-fixtures';
import {
  encodeLspMessage,
  jsonRpcMessageSchema,
  LanguageServer,
  LspFrameDecoder,
  type JsonRpcMessage,
} from './server';
import { scheduler } from 'node:timers/promises';
import { LspServerCapability } from './models';
import { LspServerStatus } from './types';

const { spawnMock } = vi.hoisted(() => ({ spawnMock: vi.fn() }));

vi.mock('node:child_process', () => ({ spawn: spawnMock, exec: vi.fn() }));

const initializeMessage = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { processId: 4242, capabilities: {} },
};

const hoverParams = {
  textDocument: { uri: 'file:///x.ts' },
  position: { line: 0, character: 0 },
};

function frame(body: string): Buffer {
  return Buffer.from(
    `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
    'utf8'
  );
}

function parseJsonRpcMessage(message: unknown): JsonRpcMessage {
  const parsed = jsonRpcMessageSchema.safeParse(message);
  expect.assert(parsed.success, 'not a JSON-RPC message');
  return parsed.data;
}

function decodeAll(chunks: Buffer[]): JsonRpcMessage[] {
  const decoder = new LspFrameDecoder();
  return chunks
    .flatMap(chunk => decoder.decode(chunk))
    .map(parseJsonRpcMessage);
}

function createServer(
  name = 'typescript',
  onFailure?: (err: Error) => void,
  signal = new AbortController().signal
) {
  const child = mockChildProcess();
  const server = new LanguageServer(name, child, signal, onFailure);
  return { child, server };
}

function respond(child: MockChildProcess, message: JsonRpcMessage): void {
  child.stdout.emit('data', frame(JSON.stringify(message)));
}

function respondRaw(child: MockChildProcess, body: unknown): void {
  child.stdout.emit('data', frame(JSON.stringify(body)));
}

function sentMessages(child: MockChildProcess): JsonRpcMessage[] {
  const frames = child.stdin.write.mock.calls.map(call => call[0]);
  return decodeAll(frames);
}

describe('encodeLspMessage', () => {
  it('frames a message with a byte-accurate content length', () => {
    const frame = encodeLspMessage(initializeMessage);
    const text = frame.toString('utf8');
    const separatorIndex = text.indexOf('\r\n\r\n');
    const body = text.slice(separatorIndex + 4);

    expect(text.slice(0, separatorIndex)).toBe(
      `Content-Length: ${Buffer.byteLength(body, 'utf8')}`
    );
    expect(JSON.parse(body)).toEqual(initializeMessage);
  });

  it('counts UTF-8 bytes rather than characters', () => {
    const message = { jsonrpc: '2.0', method: 'textDocument/hover' };
    const frame = encodeLspMessage(message);
    const body = Buffer.from(JSON.stringify(message), 'utf8');

    expect(frame.length).toBe(
      body.length + `Content-Length: ${body.length}\r\n\r\n`.length
    );
  });
});

describe('LspFrameDecoder', () => {
  it('parses a complete frame from a single chunk', () => {
    expect(decodeAll([encodeLspMessage(initializeMessage)])).toEqual([
      initializeMessage,
    ]);
  });

  it('parses multiple frames delivered in one chunk', () => {
    const first = { jsonrpc: '2.0', id: 1, result: {} };
    const second = { jsonrpc: '2.0', id: 2, result: {} };

    expect(
      decodeAll([
        Buffer.concat([encodeLspMessage(first), encodeLspMessage(second)]),
      ])
    ).toEqual([first, second]);
  });

  it('reassembles a frame split across chunks', () => {
    const frame = encodeLspMessage(initializeMessage);
    const splitAt = Math.floor(frame.length / 2);

    expect(
      decodeAll([frame.subarray(0, splitAt), frame.subarray(splitAt)])
    ).toEqual([initializeMessage]);
  });

  it('buffers a partial header until the remainder arrives', () => {
    const frame = encodeLspMessage(initializeMessage);
    const decoder = new LspFrameDecoder();

    expect(decoder.decode(frame.subarray(0, 5))).toEqual([]);
    expect(decoder.decode(frame.subarray(5))).toEqual([initializeMessage]);
  });

  it('buffers a partial body until the declared length arrives', () => {
    const frame = encodeLspMessage(initializeMessage);
    const headerLength = frame.toString('utf8').indexOf('\r\n\r\n') + 4;
    const decoder = new LspFrameDecoder();

    expect(decoder.decode(frame.subarray(0, headerLength))).toEqual([]);
    expect(decoder.decode(frame.subarray(headerLength))).toEqual([
      initializeMessage,
    ]);
  });

  it('keeps buffered state across pushes', () => {
    const decoder = new LspFrameDecoder();
    const first = { jsonrpc: '2.0', id: 1, result: {} };
    const second = { jsonrpc: '2.0', id: 2, result: {} };
    const frame = encodeLspMessage(first);
    const splitAt = frame.length - 4;

    expect(decoder.decode(frame.subarray(0, splitAt))).toEqual([]);
    expect(
      decoder.decode(
        Buffer.concat([frame.subarray(splitAt), encodeLspMessage(second)])
      )
    ).toEqual([first, second]);
  });

  it('returns the parsed JSON body of a frame as-is', () => {
    const decoder = new LspFrameDecoder();

    expect(decoder.decode(frame('{"nope":true}'))).toEqual([{ nope: true }]);
  });
});

describe('LanguageServer', () => {
  it('resolves request with the result field of the response', async () => {
    const { child, server } = createServer();
    const pending = server.request('textDocument/hover', hoverParams);

    respond(child, {
      jsonrpc: '2.0',
      id: 1,
      result: { contents: { kind: 'markdown', value: 'hover' } },
    });

    await expect(pending).resolves.toEqual({
      contents: { kind: 'markdown', value: 'hover' },
    });
  });

  it('rejects request when the response carries a JSON-RPC error', async () => {
    const { child, server } = createServer();
    const pending = server.request('textDocument/hover', hoverParams);

    respond(child, {
      jsonrpc: '2.0',
      id: 1,
      error: { code: -32601, message: 'Method not found' },
    });

    await expect(pending).rejects.toThrow('Method not found');
    await expect(pending).rejects.toThrow(/-32601/);
  });

  it('carries the JSON-RPC error code on the rejection', async () => {
    const { child, server } = createServer();
    const pending = server.request('textDocument/hover', hoverParams);

    respond(child, {
      jsonrpc: '2.0',
      id: 1,
      error: { code: -32601, message: 'Method not found' },
    });

    await expect(pending).rejects.toMatchObject({ code: -32601 });
  });

  it('rejects a pending request when the response is malformed', async () => {
    const { child, server } = createServer();
    const pending = server.request('textDocument/hover', hoverParams);

    respondRaw(child, { jsonrpc: '2.0', id: 1, error: { code: 'bogus' } });

    await expect(pending).rejects.toThrow('malformed');
  });

  it('rejects a response whose result fails the method schema', async () => {
    const { child, server } = createServer();
    const pending = server.request('textDocument/hover', hoverParams);

    respond(child, { jsonrpc: '2.0', id: 1, result: { contents: 42 } });

    await expect(pending).rejects.toThrow(
      'Language server "typescript" sent an unexpected result for "textDocument/hover"'
    );
  });

  it('passes a schema-valid result through to the caller', async () => {
    const { child, server } = createServer();
    const pending = server.request('textDocument/definition', hoverParams);

    const location = {
      uri: 'file:///y.ts',
      range: {
        start: { line: 1, character: 2 },
        end: { line: 1, character: 4 },
      },
    };
    respond(child, { jsonrpc: '2.0', id: 1, result: location });

    const result = await pending;
    expect(result).toEqual(location);
  });

  it('sends a notification without an id', () => {
    const { child, server } = createServer();

    server.notify('workspace/didChangeConfiguration', { settings: {} });

    expect(sentMessages(child)).toEqual([
      {
        jsonrpc: '2.0',
        method: 'workspace/didChangeConfiguration',
        params: { settings: {} },
      },
    ]);
  });

  it('sends didOpen on first sync and didChange only when the text changed', () => {
    const { child, server } = createServer();

    server.syncDocument('file:///a.ts', 'typescript', 'const a = 1;');
    server.syncDocument('file:///a.ts', 'typescript', 'const a = 1;');
    server.syncDocument('file:///a.ts', 'typescript', 'const a = 2;');

    expect(sentMessages(child)).toEqual([
      {
        jsonrpc: '2.0',
        method: 'textDocument/didOpen',
        params: {
          textDocument: {
            uri: 'file:///a.ts',
            languageId: 'typescript',
            version: 1,
            text: 'const a = 1;',
          },
        },
      },
      {
        jsonrpc: '2.0',
        method: 'textDocument/didChange',
        params: {
          textDocument: { uri: 'file:///a.ts', version: 2 },
          contentChanges: [{ text: 'const a = 2;' }],
        },
      },
    ]);
  });

  it('ignores frames whose body is not a JSON-RPC message', () => {
    const { child, server } = createServer();

    respondRaw(child, { nope: true });

    expect(server.status).toBe(LspServerStatus.ACTIVE);
  });

  it('caches publishDiagnostics notifications per uri', () => {
    const { child, server } = createServer();
    expect(server.getDiagnostics('file:///a.ts').hasValue()).toBe(false);

    const diagnostics = [
      {
        range: {
          start: { line: 0, character: 0 },
          end: { line: 0, character: 1 },
        },
        severity: 1,
        message: 'something is off',
        source: 'tsc',
      },
    ];
    respond(child, {
      jsonrpc: '2.0',
      method: 'textDocument/publishDiagnostics',
      params: { uri: 'file:///a.ts', diagnostics },
    });

    const cached = server.getDiagnostics('file:///a.ts');
    expect.assert(cached.hasValue());
    expect(cached.value()).toEqual(diagnostics);
    expect(server.getDiagnostics('file:///b.ts').hasValue()).toBe(false);
  });

  it('drops malformed diagnostics instead of caching them', () => {
    const { child, server } = createServer();
    const valid = {
      range: {
        start: { line: 0, character: 0 },
        end: { line: 0, character: 1 },
      },
      message: 'ok',
    };

    respond(child, {
      jsonrpc: '2.0',
      method: 'textDocument/publishDiagnostics',
      params: {
        uri: 'file:///a.ts',
        diagnostics: [valid, { message: 'no range' }],
      },
    });

    const cached = server.getDiagnostics('file:///a.ts');
    expect.assert(cached.hasValue());
    expect(cached.value()).toEqual([valid]);
  });

  it('caches empty diagnostics lists once the server publishes them', () => {
    const { child, server } = createServer();

    respond(child, {
      jsonrpc: '2.0',
      method: 'textDocument/publishDiagnostics',
      params: { uri: 'file:///a.ts', diagnostics: [] },
    });

    const cached = server.getDiagnostics('file:///a.ts');
    expect.assert(cached.hasValue());
    expect(cached.value()).toEqual([]);
  });

  it('resolves waitForDiagnostics once diagnostics arrive', async () => {
    const { child, server } = createServer();
    const diagnostics = [
      {
        range: {
          start: { line: 1, character: 2 },
          end: { line: 1, character: 3 },
        },
        message: 'late',
      },
    ];
    setTimeout(
      () =>
        respond(child, {
          jsonrpc: '2.0',
          method: 'textDocument/publishDiagnostics',
          params: { uri: 'file:///a.ts', diagnostics },
        }),
      30
    );

    await expect(
      server.waitForDiagnostics('file:///a.ts', 1000)
    ).resolves.toEqual(diagnostics);
  });

  it('resolves waitForDiagnostics with an empty array on timeout', async () => {
    const { server } = createServer();

    await expect(
      server.waitForDiagnostics('file:///a.ts', 150)
    ).resolves.toEqual([]);
  });
});

describe('LanguageServer server-to-client requests', () => {
  it('answers workspace/configuration with one null per requested item', () => {
    const { child, server } = createServer();

    respond(child, {
      jsonrpc: '2.0',
      id: 7,
      method: 'workspace/configuration',
      params: { items: [{ section: 'typescript' }, { section: 'format' }] },
    });

    expect(sentMessages(child)).toEqual([
      { jsonrpc: '2.0', id: 7, result: [null, null] },
    ]);
    expect(server.status).toBe(LspServerStatus.ACTIVE);
  });

  it('answers workspace/configuration with an empty array when items are missing', () => {
    const { child } = createServer();

    respond(child, {
      jsonrpc: '2.0',
      id: 7,
      method: 'workspace/configuration',
      params: {},
    });

    expect(sentMessages(child)).toEqual([
      { jsonrpc: '2.0', id: 7, result: [] },
    ]);
  });

  it('answers capability registration requests with a null result', () => {
    const { child } = createServer();

    respond(child, {
      jsonrpc: '2.0',
      id: 3,
      method: 'client/registerCapability',
      params: { registrations: [] },
    });

    expect(sentMessages(child)).toEqual([
      { jsonrpc: '2.0', id: 3, result: null },
    ]);
  });

  it('declines workspace/applyEdit without applying the edit', () => {
    const { child, server } = createServer();

    respond(child, {
      jsonrpc: '2.0',
      id: 5,
      method: 'workspace/applyEdit',
      params: { edit: {} },
    });

    expect(sentMessages(child)).toEqual([
      {
        jsonrpc: '2.0',
        id: 5,
        result: {
          applied: false,
          failureReason: 'applyEdit is not supported by this client',
        },
      },
    ]);
    expect(server.status).toBe(LspServerStatus.ACTIVE);
  });

  it('rejects unknown server requests with METHOD_NOT_FOUND', () => {
    const { child } = createServer();

    respond(child, {
      jsonrpc: '2.0',
      id: 9,
      method: 'workspace/semanticTokens/refresh',
    });

    expect(sentMessages(child)).toEqual([
      {
        jsonrpc: '2.0',
        id: 9,
        error: {
          code: -32601,
          message: 'Method not found: workspace/semanticTokens/refresh',
        },
      },
    ]);
  });

  it('still routes responses to pending requests alongside server requests', async () => {
    const { child, server } = createServer();
    const pending = server.request('textDocument/hover', hoverParams);

    respond(child, {
      jsonrpc: '2.0',
      id: 2,
      method: 'window/workDoneProgress/create',
      params: { token: 'polling' },
    });
    respond(child, {
      jsonrpc: '2.0',
      id: 1,
      result: { contents: { kind: 'markdown', value: 'hover' } },
    });

    await expect(pending).resolves.toEqual({
      contents: { kind: 'markdown', value: 'hover' },
    });
    expect(sentMessages(child)).toEqual([
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'textDocument/hover',
        params: hoverParams,
      },
      { jsonrpc: '2.0', id: 2, result: null },
    ]);
  });
});

describe('LanguageServer lifecycle', () => {
  it('fails in-flight requests and reports failure once when the child exits', async () => {
    const onFailure = vi.fn();
    const { child, server } = createServer('typescript', onFailure);
    const pending = server.request('textDocument/hover', hoverParams);
    pending.catch(() => {});

    child.emit('exit');

    await expect(pending).rejects.toThrow(/exited/);
    expect(server.status).toBe(LspServerStatus.FAILED);
    expect(onFailure).toHaveBeenCalledTimes(1);
  });

  it('fails in-flight requests and reports failure once when the child errors', async () => {
    const onFailure = vi.fn();
    const { child, server } = createServer('typescript', onFailure);
    const pending = server.request('textDocument/hover', hoverParams);
    pending.catch(() => {});

    child.emit('error', new Error('spawn gone'));

    await expect(pending).rejects.toThrow('spawn gone');
    expect(server.status).toBe(LspServerStatus.FAILED);
    expect(onFailure).toHaveBeenCalledTimes(1);
  });

  it('fails in-flight requests when the constructor signal aborts', async () => {
    const onFailure = vi.fn();
    const controller = new AbortController();
    const { server } = createServer('typescript', onFailure, controller.signal);
    const pending = server.request('textDocument/hover', hoverParams);
    pending.catch(() => {});

    controller.abort();

    await expect(pending).rejects.toThrow(/aborted/);
    expect(server.status).toBe(LspServerStatus.FAILED);
    expect(onFailure).toHaveBeenCalledTimes(1);
  });

  it('fails in-flight requests when a stdin write errors (EPIPE)', async () => {
    const { child, server } = createServer();
    const pending = server.request('textDocument/hover', hoverParams);
    pending.catch(() => {});

    child.stdin.emit('error', new Error('write EPIPE'));

    await expect(pending).rejects.toThrow(/EPIPE/);
    expect(server.status).toBe(LspServerStatus.FAILED);
  });

  it('fails only once when exit, error, and stdin error all fire', async () => {
    const onFailure = vi.fn();
    const { child, server } = createServer('typescript', onFailure);
    const pending = server.request('textDocument/hover', hoverParams);
    pending.catch(() => {});

    child.emit('exit');
    child.emit('error', new Error('spawn gone'));
    child.stdin.emit('error', new Error('write EPIPE'));

    await expect(pending).rejects.toThrow(/exited/);
    expect(server.status).toBe(LspServerStatus.FAILED);
    expect(onFailure).toHaveBeenCalledTimes(1);
  });

  it('kills the child with SIGTERM on close and resolves when it exits', async () => {
    const { child, server } = createServer();

    const closing = server.close();
    respond(child, { jsonrpc: '2.0', id: 1, result: null });
    await scheduler.yield();
    child.emit('exit');

    await expect(closing).resolves.toBeUndefined();
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
  });

  it('sends the shutdown request and exit notification before the kill signal', async () => {
    const { child, server } = createServer();
    const messagesAtKill: JsonRpcMessage[][] = [];
    child.kill.mockImplementation(() => {
      messagesAtKill.push(sentMessages(child));
      return undefined;
    });

    const closing = server.close();
    respond(child, { jsonrpc: '2.0', id: 1, result: null });
    await scheduler.yield();
    child.emit('exit');

    await expect(closing).resolves.toBeUndefined();
    expect(sentMessages(child)).toEqual([
      { jsonrpc: '2.0', id: 1, method: 'shutdown', params: null },
      { jsonrpc: '2.0', method: 'exit', params: null },
    ]);
    expect(messagesAtKill).toEqual([
      [
        { jsonrpc: '2.0', id: 1, method: 'shutdown', params: null },
        { jsonrpc: '2.0', method: 'exit', params: null },
      ],
    ]);
  });

  it('proceeds with teardown when the shutdown request fails', async () => {
    const { child, server } = createServer();

    const closing = server.close();
    child.emit('exit');
    child.exitCode = 1;

    await expect(closing).resolves.toBeUndefined();
    expect(sentMessages(child)).toEqual([
      { jsonrpc: '2.0', id: 1, method: 'shutdown', params: null },
      { jsonrpc: '2.0', method: 'exit', params: null },
    ]);
    expect(child.kill).not.toHaveBeenCalled();
  });

  it('resolves close via the 2s timeout when the child never exits', async () => {
    vi.useFakeTimers();
    try {
      const { child, server } = createServer();

      const closing = server.close();
      respond(child, { jsonrpc: '2.0', id: 1, result: null });
      await vi.advanceTimersByTimeAsync(2000);

      await expect(closing).resolves.toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('LanguageServer.start', () => {
  it('fails without spawning when the activation signal is already aborted', async () => {
    spawnMock.mockReset().mockReturnValue(mockChildProcess());
    const controller = new AbortController();
    controller.abort();

    const result = await LanguageServer.start(
      'typescript',
      {
        name: 'typescript',
        command: 'typescript-language-server',
        args: ['--stdio'],
        sourcePath: 'builtin',
      },
      '/project',
      controller.signal
    );

    expect(result.ok).toBe(false);
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('declares the push-diagnostics capability during initialization', async () => {
    const child = mockChildProcess();
    spawnMock.mockReset().mockReturnValue(child);

    const pending = LanguageServer.start(
      'typescript',
      {
        name: 'typescript',
        command: 'typescript-language-server',
        args: ['--stdio'],
        sourcePath: 'builtin',
      },
      '/project',
      new AbortController().signal
    );
    respond(child, {
      jsonrpc: '2.0',
      id: 1,
      result: { capabilities: {} },
    });

    const result = await pending;
    expect(result.ok).toBe(true);

    const initialize = sentMessages(child).find(
      message => message.method === 'initialize'
    );
    expect(initialize?.method).toBe('initialize');
    expect(initialize?.params).toEqual({
      processId: expect.any(Number),
      capabilities: {
        textDocument: { publishDiagnostics: { versionSupport: true } },
      },
      rootUri: 'file:///project',
    });
  });

  it('treats an explicitly false capability as unsupported', async () => {
    const child = mockChildProcess();
    spawnMock.mockReturnValue(child);

    try {
      const pending = LanguageServer.start(
        'typescript',
        {
          name: 'typescript',
          command: 'typescript-language-server',
          args: ['--stdio'],
          sourcePath: 'builtin',
        },
        '/tmp/cwd',
        new AbortController().signal
      );
      respond(child, {
        jsonrpc: '2.0',
        id: 1,
        result: { capabilities: { hoverProvider: false } },
      });

      const result = await pending;
      expect.assert(result.ok);
      const server = result.data;

      expect(server.hasCapability(LspServerCapability.HOVER_PROVIDER)).toBe(
        false
      );
    } finally {
      spawnMock.mockReset();
    }
  });

  it('captures the server capabilities advertised by the initialize result', async () => {
    const child = mockChildProcess();
    spawnMock.mockReturnValue(child);

    try {
      const pending = LanguageServer.start(
        'typescript',
        {
          name: 'typescript',
          command: 'typescript-language-server',
          args: ['--stdio'],
          sourcePath: 'builtin',
        },
        '/tmp/cwd',
        new AbortController().signal
      );
      respond(child, {
        jsonrpc: '2.0',
        id: 1,
        result: {
          capabilities: {
            hoverProvider: true,
            textDocumentSync: 2,
            renameProvider: { prepareProvider: true },
          },
        },
      });

      const result = await pending;
      expect.assert(result.ok);
      const server = result.data;

      expect(server.hasCapability(LspServerCapability.HOVER_PROVIDER)).toBe(
        true
      );
      expect(server.hasCapability(LspServerCapability.TEXT_DOCUMENT_SYNC)).toBe(
        true
      );
      expect(server.hasCapability(LspServerCapability.RENAME_PROVIDER)).toBe(
        true
      );
      expect(server.hasCapability(LspServerCapability.REFERENCE_PROVIDER)).toBe(
        false
      );
    } finally {
      spawnMock.mockReset();
    }
  });

  it('reports no capabilities when the initialize result advertises none', async () => {
    const child = mockChildProcess();
    spawnMock.mockReturnValue(child);

    try {
      const pending = LanguageServer.start(
        'typescript',
        {
          name: 'typescript',
          command: 'typescript-language-server',
          args: ['--stdio'],
          sourcePath: 'builtin',
        },
        '/tmp/cwd',
        new AbortController().signal
      );
      respond(child, {
        jsonrpc: '2.0',
        id: 1,
        result: { capabilities: {} },
      });

      const result = await pending;
      expect.assert(result.ok);
      const server = result.data;

      expect(server.hasCapability(LspServerCapability.HOVER_PROVIDER)).toBe(
        false
      );
      expect(server.hasCapability(LspServerCapability.TEXT_DOCUMENT_SYNC)).toBe(
        false
      );
      expect(server.hasCapability(LspServerCapability.RENAME_PROVIDER)).toBe(
        false
      );
    } finally {
      spawnMock.mockReset();
    }
  });

  it('starts with empty capabilities and reports no capability before initialization', () => {
    const { server } = createServer();

    expect(server.capabilities).toEqual({});
    expect(server.hasCapability(LspServerCapability.HOVER_PROVIDER)).toBe(
      false
    );
  });
});

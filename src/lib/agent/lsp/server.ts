import { isNil } from '@vxti/typed';
import { spawn, type ChildProcess } from 'node:child_process';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { optional, type Optional } from '../../optional';
import { Result } from '../../result';
import type { Diagnostic, LspServerDefinition } from './types';

const REQUEST_TIMEOUT_MS = 15_000;
const CLOSE_TIMEOUT_MS = 2_000;
const DIAGNOSTICS_POLL_INTERVAL_MS = 100;
const HEADER_SEPARATOR = '\r\n\r\n';
const CONTENT_LENGTH_PATTERN = /Content-Length: (\d+)/i;

export function encodeLspMessage(message: object): Buffer {
  const body = Buffer.from(JSON.stringify(message), 'utf8');
  const header = Buffer.from(
    `Content-Length: ${body.byteLength}${HEADER_SEPARATOR}`,
    'utf8'
  );
  return Buffer.concat([header, body]);
}

export class LspFrameDecoder {
  private _buffer: Buffer = Buffer.alloc(0);

  public push(chunk: Buffer): object[] {
    this._buffer = Buffer.concat([this._buffer, chunk]);

    const messages: object[] = [];
    for (;;) {
      const message = this._nextMessage();
      if (isNil(message)) break;
      messages.push(message);
    }
    return messages;
  }

  private _nextMessage(): object | undefined {
    const headerEnd = this._buffer.indexOf(HEADER_SEPARATOR);
    if (headerEnd < 0) return undefined;

    const contentLength = parseContentLength(
      this._buffer.subarray(0, headerEnd).toString('utf8')
    );
    if (isNil(contentLength)) return undefined;

    const bodyStart = headerEnd + HEADER_SEPARATOR.length;
    const bodyEnd = bodyStart + contentLength;
    if (this._buffer.length < bodyEnd) return undefined;

    const body = this._buffer.subarray(bodyStart, bodyEnd).toString('utf8');
    this._buffer = this._buffer.subarray(bodyEnd);
    return JSON.parse(body) as object;
  }
}

function parseContentLength(header: string): number | undefined {
  const match = CONTENT_LENGTH_PATTERN.exec(header);
  return isNil(match) ? undefined : Number(match[1]);
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
}

interface JsonRpcError {
  code: number;
  message: string;
}

export const METHOD_NOT_FOUND = -32601;

export class LspRequestError extends Error {
  public readonly code: number;

  public constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

export function isMethodNotFound(err: unknown): boolean {
  return (err as { code?: unknown } | undefined)?.code === METHOD_NOT_FOUND;
}

interface TrackedDocument {
  languageId: string;
  version: number;
  text: string;
}

export class LanguageServer {
  public readonly name: string;

  private readonly _child: ChildProcess;
  private readonly _decoder = new LspFrameDecoder();
  private readonly _pending = new Map<number, PendingRequest>();
  private readonly _documents = new Map<string, TrackedDocument>();
  private readonly _diagnostics = new Map<string, Diagnostic[]>();
  private _onFailure?: (err: Error) => void;
  private _status: 'active' | 'failed' = 'active';
  private _nextId = 1;

  private constructor(
    name: string,
    child: ChildProcess,
    signal: AbortSignal,
    onFailure?: (err: Error) => void
  ) {
    this.name = name;
    this._child = child;
    this._onFailure = onFailure;

    child.stdout?.on('data', (chunk: Buffer) => this._onData(chunk));
    // Drain stderr so a chatty server cannot fill the ~64KB pipe buffer and deadlock.
    child.stderr?.on('data', () => {});
    // A write racing the server's death would emit an unhandled EPIPE that crashes the host.
    child.stdin?.on('error', err => this._fail(err));
    child.on('error', err => this._fail(err));
    child.on('exit', () =>
      this._fail(new Error(`Language server "${name}" exited`))
    );
    signal.addEventListener(
      'abort',
      () => this._fail(new Error(`Language server "${name}" was aborted`)),
      { once: true }
    );
  }

  public get status(): 'active' | 'failed' {
    return this._status;
  }

  public async request(
    method: string,
    params: object,
    signal?: AbortSignal
  ): Promise<unknown> {
    const id = this._nextId++;
    const response = new Promise<unknown>((resolve, reject) => {
      this._pending.set(id, { resolve, reject });
    });
    this._send({ jsonrpc: '2.0', id, method, params });

    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const expiry = new Promise<never>((_, reject) => {
      timeout.addEventListener(
        'abort',
        () =>
          reject(
            new Error(
              `Language server "${this.name}" did not answer "${method}" within ${REQUEST_TIMEOUT_MS / 1000}s`
            )
          ),
        { once: true }
      );
    });
    const aborted = new Promise<never>((_, reject) => {
      signal?.addEventListener(
        'abort',
        () =>
          reject(new Error(`Language server "${this.name}" request aborted`)),
        { once: true }
      );
    });

    response.catch(() => {});
    expiry.catch(() => {});
    aborted.catch(() => {});

    try {
      return await Promise.race([response, expiry, aborted]);
    } finally {
      this._pending.delete(id);
    }
  }

  public notify(method: string, params: object): void {
    this._send({ jsonrpc: '2.0', method, params });
  }

  public syncDocument(uri: string, languageId: string, text: string): void {
    const tracked = this._documents.get(uri);

    if (isNil(tracked)) {
      this._documents.set(uri, { languageId, version: 1, text });
      this.notify('textDocument/didOpen', {
        textDocument: { uri, languageId, version: 1, text },
      });
      return;
    }

    if (tracked.text === text) return;

    const version = tracked.version + 1;
    this._documents.set(uri, { languageId, version, text });
    this.notify('textDocument/didChange', {
      textDocument: { uri, version },
      contentChanges: [{ text }],
    });
  }

  public getDiagnostics(uri: string): Optional<Diagnostic[]> {
    const cached = this._diagnostics.get(uri);
    return isNil(cached) ? optional() : optional(cached);
  }

  public async waitForDiagnostics(
    uri: string,
    timeoutMs = 3000
  ): Promise<Diagnostic[]> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const cached = this.getDiagnostics(uri);
      if (cached.hasValue) return cached.value();
      if (Date.now() >= deadline) return [];
      await new Promise(resolve => {
        setTimeout(resolve, DIAGNOSTICS_POLL_INTERVAL_MS);
      });
    }
  }

  public async close(): Promise<void> {
    try {
      if (this._child.exitCode === null && this._child.signalCode === null) {
        this._child.kill('SIGTERM');
      }
      await this._waitForExit();
    } catch {
      // Best-effort teardown: a failed close must not break the shutdown.
    }
  }

  private _waitForExit(): Promise<void> {
    return new Promise(resolve => {
      const child = this._child;
      if (child.exitCode !== null || child.signalCode !== null)
        return resolve();

      const timer = setTimeout(resolve, CLOSE_TIMEOUT_MS);
      timer.unref();
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  private _onData(chunk: Buffer): void {
    let messages: object[];
    try {
      messages = this._decoder.push(chunk);
    } catch (err) {
      this._fail(err);
      return;
    }
    messages.forEach(message => this._onMessage(message));
  }

  private _onMessage(message: object): void {
    const id = (message as { id?: unknown }).id;
    if (typeof id !== 'number') {
      this._onNotification(message);
      return;
    }

    const pending = this._pending.get(id);
    if (isNil(pending)) return;

    this._pending.delete(id);

    const response = message as { result?: unknown; error?: JsonRpcError };
    if (response.error) {
      const { code, message: errorMessage } = response.error;
      pending.reject(
        new LspRequestError(
          code,
          `Language server "${this.name}" request failed (code ${code}): ${errorMessage}`
        )
      );
      return;
    }

    pending.resolve(response.result);
  }

  private _onNotification(message: object): void {
    const { method, params } = message as {
      method?: unknown;
      params?: unknown;
    };
    if (method !== 'textDocument/publishDiagnostics') return;

    const { uri, diagnostics } = (params ?? {}) as {
      uri?: unknown;
      diagnostics?: unknown;
    };
    if (typeof uri !== 'string' || !Array.isArray(diagnostics)) return;
    this._diagnostics.set(uri, diagnostics as Diagnostic[]);
  }

  private _send(message: object): void {
    this._child.stdin?.write(encodeLspMessage(message));
  }

  private _fail(err: unknown): void {
    if (this._status === 'failed') return;

    this._status = 'failed';
    const failure = err instanceof Error ? err : new Error(String(err));
    this._pending.forEach(pending => pending.reject(failure));
    this._pending.clear();
    this._onFailure?.(failure);
  }

  // eslint-disable-next-line max-params -- mirrors the constructor signature (name, child, signal, onFailure)
  static async start(
    name: string,
    definition: LspServerDefinition,
    cwd: string,
    signal: AbortSignal,
    onFailure?: (err: Error) => void
  ): Promise<Result<LanguageServer, unknown>> {
    if (signal.aborted) {
      return Result.Error(
        new Error(`Language server "${name}" activation was aborted`)
      );
    }

    const child = spawn(definition.command, definition.args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      cwd,
    });
    const server = new LanguageServer(name, child, signal, onFailure);

    try {
      await server.request(
        'initialize',
        {
          processId: process.pid,
          capabilities: {
            textDocument: {
              publishDiagnostics: { versionSupport: true },
            },
          },
          rootUri: pathToFileURL(cwd).href,
        },
        signal
      );
      server.notify('initialized', {});
      return Result.Ok(server);
    } catch (err: unknown) {
      await server.close();
      return Result.Error(err);
    }
  }
}

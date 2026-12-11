import { isNil, isNotNil } from '@vxti/typed';
import { spawn } from 'node:child_process';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { optional, type Optional } from '../../optional';
import { Result } from '@/utils';
import {
  configurationParamsSchema,
  diagnosticSchema,
  diagnosticsReportSchema,
  lspMethodSchemas,
  METHOD_NOT_FOUND,
  methodNotFoundErrorSchema,
  notificationSchema,
  requestMessageSchema,
  responseSchema,
  serverRequestMessageSchema,
  type LspMethod,
  type LspRequestParams,
  type LspRequestResult,
} from './models';
import type { Diagnostic, LspServerDefinition } from './types';

const REQUEST_TIMEOUT_MS = 15_000;
const SHUTDOWN_TIMEOUT_MS = 2_000;
const CLOSE_TIMEOUT_MS = 2_000;
const DIAGNOSTICS_POLL_INTERVAL_MS = 100;
const HEADER_SEPARATOR = '\r\n\r\n';
const CONTENT_LENGTH_PATTERN = /Content-Length: (\d+)/i;

export const jsonRpcMessageSchema = z.looseObject({
  jsonrpc: z.optional(z.string()),
  id: z.optional(z.number()),
  method: z.optional(z.string()),
  params: z.optional(z.unknown()),
  result: z.optional(z.unknown()),
  error: z.optional(z.looseObject({ code: z.number(), message: z.string() })),
});

export type JsonRpcMessage = z.infer<typeof jsonRpcMessageSchema>;

export function encodeLspMessage(message: JsonRpcMessage): Buffer {
  const body = Buffer.from(JSON.stringify(message), 'utf8');
  const header = Buffer.from(
    `Content-Length: ${body.byteLength}${HEADER_SEPARATOR}`,
    'utf8'
  );
  return Buffer.concat([header, body]);
}

export class LspFrameDecoder {
  private _buffer: Buffer = Buffer.alloc(0);

  public push(chunk: Buffer): unknown[] {
    this._buffer = Buffer.concat([this._buffer, chunk]);

    const messages: unknown[] = [];
    for (;;) {
      const message = this._nextMessage();
      if (isNil(message)) break;
      messages.push(message);
    }
    return messages;
  }

  private _nextMessage(): unknown {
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
    return JSON.parse(body);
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

export function isMethodNotFound(err: unknown): boolean {
  return methodNotFoundErrorSchema.validate(err);
}

function filterValidDiagnostics(values: unknown[]): Diagnostic[] {
  return values.flatMap(value => {
    const parsed = diagnosticSchema.safeParse(value);
    return parsed.success ? [parsed.data] : [];
  });
}

export class LspRequestError extends Error {
  public readonly code: number;

  public constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

interface TrackedDocument {
  languageId: string;
  version: number;
  text: string;
}

// The slice of ChildProcess behaviour the server actually uses. Kept structural
// so a process fake in tests satisfies it without casts.
interface LspServerProcess {
  readonly stdin: {
    write(chunk: Buffer): unknown;
    on(event: 'error', listener: (err: Error) => void): unknown;
  } | null;
  readonly stdout: {
    on(event: 'data', listener: (chunk: Buffer) => void): unknown;
  } | null;
  readonly stderr: {
    on(event: 'data', listener: (chunk: Buffer) => void): unknown;
  } | null;
  on(event: 'error', listener: (err: Error) => void): unknown;
  on(event: 'exit', listener: () => void): unknown;
  once(event: 'exit', listener: () => void): unknown;
  kill(signal?: NodeJS.Signals): unknown;
  readonly exitCode: number | null;
  readonly signalCode: string | null;
}

export class LanguageServer {
  public readonly name: string;

  private readonly _child: LspServerProcess;
  private readonly _decoder = new LspFrameDecoder();
  private readonly _pending = new Map<number, PendingRequest>();
  private readonly _documents = new Map<string, TrackedDocument>();
  private readonly _diagnostics = new Map<string, Diagnostic[]>();
  private readonly _onFailure?: (err: Error) => void;
  private _status: 'active' | 'failed' = 'active';
  private _nextId = 1;

  public constructor(
    name: string,
    child: LspServerProcess,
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

  public async request<M extends LspMethod>(
    method: M,
    params: LspRequestParams<M>,
    signal?: AbortSignal
  ): Promise<LspRequestResult<M>> {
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
      const raw = await Promise.race([response, expiry, aborted]);
      const resultSchema: z.ZodType<unknown> = lspMethodSchemas[method].result;
      const parsed = resultSchema.safeParse(raw);
      if (!parsed.success) {
        throw new Error(
          `Language server "${this.name}" sent an unexpected result for "${method}"`
        );
      }
      return parsed.data as LspRequestResult<M>;
    } finally {
      this._pending.delete(id);
    }
  }

  public notify(method: string, params: unknown): void {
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
      if (cached.hasValue()) return cached.value();
      if (Date.now() >= deadline) return [];
      await new Promise(resolve => {
        setTimeout(resolve, DIAGNOSTICS_POLL_INTERVAL_MS);
      });
    }
  }

  public async close(): Promise<void> {
    try {
      await this._gracefulShutdown();
      if (isNil(this._child.exitCode) && isNil(this._child.signalCode)) {
        this._child.kill('SIGTERM');
      }
      await this._waitForExit();
    } catch {
      // Best-effort teardown: a failed close must not break the shutdown.
    }
  }

  private async _gracefulShutdown(): Promise<void> {
    if (isNotNil(this._child.exitCode) || isNotNil(this._child.signalCode))
      return;

    try {
      await this.request(
        'shutdown',
        null,
        AbortSignal.timeout(SHUTDOWN_TIMEOUT_MS)
      );
    } catch {
      // The server may be hung or already gone; teardown continues regardless.
    }
    this.notify('exit', null);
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
    let messages: unknown[];
    try {
      messages = this._decoder.push(chunk);
    } catch (err) {
      this._fail(err);
      return;
    }
    messages.forEach(message => this._onMessage(message));
  }

  private _onMessage(message: unknown): void {
    const serverRequest = serverRequestMessageSchema.safeParse(message);
    if (serverRequest.success) {
      this._onServerRequest(
        serverRequest.data.id,
        serverRequest.data.method,
        serverRequest.data.params
      );
      return;
    }

    const requestId = requestMessageSchema.safeParse(message);
    if (!requestId.success) {
      this._onNotification(message);
      return;
    }

    const pending = this._pending.get(requestId.data.id);
    if (isNil(pending)) return;

    this._pending.delete(requestId.data.id);

    const response = responseSchema.safeParse(message);
    if (!response.success) {
      pending.reject(
        new Error(`Language server "${this.name}" sent a malformed response`)
      );
      return;
    }

    if (response.data.error) {
      const { code, message: errorMessage } = response.data.error;
      pending.reject(
        new LspRequestError(
          code,
          `Language server "${this.name}" request failed (code ${code}): ${errorMessage}`
        )
      );
      return;
    }

    pending.resolve(response.data.result);
  }

  private _onServerRequest(id: number, method: string, params: unknown): void {
    switch (method) {
      case 'workspace/configuration': {
        const config = configurationParamsSchema.safeParse(params);
        this._send({
          jsonrpc: '2.0',
          id,
          result: config.success
            ? (config.data.items?.map(() => null) ?? [])
            : [],
        });
        return;
      }
      case 'client/registerCapability':
      case 'client/unregisterCapability':
      case 'window/workDoneProgress/create':
        this._send({ jsonrpc: '2.0', id, result: null });
        return;
      case 'workspace/applyEdit':
        this._send({
          jsonrpc: '2.0',
          id,
          result: {
            applied: false,
            failureReason: 'applyEdit is not supported by this client',
          },
        });
        return;
      default:
        this._send({
          jsonrpc: '2.0',
          id,
          error: {
            code: METHOD_NOT_FOUND,
            message: `Method not found: ${method}`,
          },
        });
    }
  }

  private _onNotification(message: unknown): void {
    const notification = notificationSchema.safeParse(message);
    if (!notification.success) return;
    if (notification.data.method !== 'textDocument/publishDiagnostics') return;

    const report = diagnosticsReportSchema.safeParse(notification.data.params);
    if (!report.success) return;
    this._diagnostics.set(
      report.data.uri,
      filterValidDiagnostics(report.data.diagnostics)
    );
  }

  private _send(message: JsonRpcMessage): void {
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

import {
  type Diagnostic,
  type LspServerDefinition,
  type LspServerName,
  LspServerStatus,
} from './types';
import { isNil, isNotNil } from '@vxti/typed';
import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import * as z from 'zod';
import {
  type AsyncResult,
  optional,
  type Optional,
  Result,
} from '@eccentric-agent/utils';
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
  serverCapabilitiesSchema,
  serverRequestMessageSchema,
  type LspServerCapability,
  type LspMethod,
  type LspRequestParams,
  type LspRequestResult,
  type ServerCapabilities,
} from './models';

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

// `initialize` results are validated only as `z.unknown()`; this narrows just
// the capabilities property so the best-effort parse below has something to read.
const initializeResultSchema = z.looseObject({
  capabilities: z.optional(z.unknown()),
});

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

  public decode(chunk: Buffer): unknown[] {
    this._buffer = Buffer.concat([this._buffer, chunk]);

    const messages: unknown[] = [];
    for (;;) {
      const message = this.consumeNextMessage();
      if (isNil(message)) break;
      messages.push(message);
    }
    return messages;
  }

  private consumeNextMessage(): unknown {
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
  resolver: PromiseWithResolvers<unknown>;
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

export class LanguageServer {
  public readonly name: LspServerName;

  private readonly _process: ChildProcessWithoutNullStreams;
  private readonly _frameDecoder = new LspFrameDecoder();
  private readonly _pending = new Map<number, PendingRequest>();
  private readonly _documents = new Map<string, TrackedDocument>();
  private readonly _diagnostics = new Map<string, Diagnostic[]>();
  private readonly _onFailure?: (err: Error) => void;
  private _status: LspServerStatus = LspServerStatus.ACTIVE;
  private _nextId = 1;
  private _capabilities: ServerCapabilities = {};

  public constructor(
    name: LspServerName,
    process: ChildProcessWithoutNullStreams,
    signal: AbortSignal,
    onFailure?: (err: Error) => void
  ) {
    this.name = name;
    this._process = process;
    this._onFailure = onFailure;

    process.stdout.on('data', (chunk: Buffer) => this.processPayload(chunk));
    // Drain stderr so a chatty server cannot fill the ~64KB pipe buffer and deadlock.
    process.stderr.on('data', () => {});
    // A write racing the server's death would emit an unhandled EPIPE that crashes the host.
    process.stdin.on('error', err => this.handleLspFailure(err));
    process.on('error', err => this.handleLspFailure(err));
    process.on('exit', () =>
      this.handleLspFailure(new Error(`Language server "${name}" exited`))
    );
    signal.addEventListener(
      'abort',
      () =>
        this.handleLspFailure(
          new Error(`Language server "${name}" was aborted`)
        ),
      { once: true }
    );
  }

  public get status(): LspServerStatus {
    return this._status;
  }

  public get capabilities(): ServerCapabilities {
    return this._capabilities;
  }

  // textDocumentSync 0 means None per the LSP spec, hence the > 0 for numbers.
  public hasCapability(name: LspServerCapability): boolean {
    const value = this._capabilities[name];
    if (isNil(value)) return false;
    if (typeof value === 'boolean') return value;
    if (typeof value === 'number') return value > 0;
    return true;
  }

  public async request<M extends LspMethod>(
    method: M,
    params: LspRequestParams<M>,
    signal?: AbortSignal
  ): Promise<LspRequestResult<M>> {
    const id = this._nextId++;

    const resolver = Promise.withResolvers<unknown>();
    this._pending.set(id, { resolver });

    this.sendMessage({ jsonrpc: '2.0', id, method, params });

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

    resolver.promise.catch(() => {});
    expiry.catch(() => {});
    aborted.catch(() => {});

    try {
      const raw = await Promise.race([resolver.promise, expiry, aborted]);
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
    this.sendMessage({ jsonrpc: '2.0', method, params });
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
      if (isNil(this._process.exitCode) && isNil(this._process.signalCode)) {
        this._process.kill('SIGTERM');
      }
      await this._waitForExit();
    } catch {
      // Best-effort teardown: a failed close must not break the shutdown.
    }
  }

  private async _gracefulShutdown(): Promise<void> {
    if (isNotNil(this._process.exitCode) || isNotNil(this._process.signalCode))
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
      const child = this._process;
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

  private processPayload(payload: Buffer): void {
    let messages: unknown[];
    try {
      messages = this._frameDecoder.decode(payload);
    } catch (err) {
      this.handleLspFailure(err);
      return;
    }
    messages.forEach(message => this._onMessage(message));
  }

  private _onMessage(message: unknown): void {
    const serverRequest = serverRequestMessageSchema.safeParse(message);
    if (serverRequest.success) {
      this.handleServerRequest(
        serverRequest.data.id,
        serverRequest.data.method,
        serverRequest.data.params
      );
      return;
    }

    const requestId = requestMessageSchema.safeParse(message);
    if (!requestId.success) {
      this.handleNotification(message);
      return;
    }

    const pending = this._pending.get(requestId.data.id);
    if (isNil(pending)) return;

    this._pending.delete(requestId.data.id);

    const response = responseSchema.safeParse(message);
    if (!response.success) {
      pending.resolver.reject(
        new Error(`Language server "${this.name}" sent a malformed response`)
      );
      return;
    }

    if (response.data.error) {
      const { code, message: errorMessage } = response.data.error;
      pending.resolver.reject(
        new LspRequestError(
          code,
          `Language server "${this.name}" request failed (code ${code}): ${errorMessage}`
        )
      );
      return;
    }

    pending.resolver.resolve(response.data.result);
  }

  private handleServerRequest(
    id: number,
    method: string,
    params: unknown
  ): void {
    switch (method) {
      case 'workspace/configuration': {
        const config = configurationParamsSchema.safeParse(params);
        this.sendMessage({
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
        this.sendMessage({ jsonrpc: '2.0', id, result: null });
        return;
      case 'workspace/applyEdit':
        this.sendMessage({
          jsonrpc: '2.0',
          id,
          result: {
            applied: false,
            failureReason: 'applyEdit is not supported by this client',
          },
        });
        return;
      default:
        this.sendMessage({
          jsonrpc: '2.0',
          id,
          error: {
            code: METHOD_NOT_FOUND,
            message: `Method not found: ${method}`,
          },
        });
    }
  }

  private handleNotification(message: unknown): void {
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

  private sendMessage(message: JsonRpcMessage): void {
    this._process.stdin.write(encodeLspMessage(message));
  }

  private handleLspFailure(err: unknown): void {
    if (this._status === LspServerStatus.FAILED) return;

    this._status = LspServerStatus.FAILED;
    const failure = err instanceof Error ? err : new Error(String(err));
    this._pending.forEach(pending => pending.resolver.reject(failure));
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
  ): AsyncResult<LanguageServer, unknown> {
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
      const result: unknown = await server.request(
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

      // Capabilities are advisory: a malformed result must not abort activation.
      const initializeResult = initializeResultSchema.safeParse(result);
      const capabilities = serverCapabilitiesSchema.safeParse(
        initializeResult.success
          ? initializeResult.data.capabilities
          : undefined
      );
      server._capabilities = capabilities.success ? capabilities.data : {};

      server.notify('initialized', {});
      return Result.Ok(server);
    } catch (err: unknown) {
      await server.close();
      return Result.Error(err);
    }
  }
}

import {
  getErrorMessage,
  type PromiseResult,
  Result,
} from '@eccentric-agent/utils';
import {
  applyMiddlewares,
  Client,
  createMiddleware,
  SSEClientTransport,
  StreamableHTTPClientTransport,
  type Transport,
  UnauthorizedError,
} from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { isNil } from '@vxti/typed';
import { first } from 'lodash-es';
import { EventEmitter } from 'node:events';
import { AgentMetadata } from '../constants';
import { Logger } from '../logger';
import { type SessionEventEmitter } from '../session/session-event-emitter';
import {
  discoverMcpConfigs,
  emitFailedConfigs,
  type DisabledMcpConfig,
  type McpInitFailure,
} from './discovery';
import {
  type McpServerCommandConfig,
  type McpServerConfig,
  McpUrlTransport,
} from './models';
import { LocalFileOAuthProvider } from './oauth-provider';

export type McpTool = PromiseResult<
  ReturnType<(typeof MCP)['prototype']['params']['client']['listTools']>
>['tools'][number];

const protocolVersion: string = '2025-11-25';
const CONNECT_TIMEOUT_MS = 30_000;

export async function loadMcpConfig(
  cwd: string,
  signal: AbortSignal,
  eventEmitter: SessionEventEmitter
): Promise<{
  servers: MCP[];
  failures: McpInitFailure[];
  disabled: DisabledMcpConfig[];
}> {
  const mcpList: MCP[] = [];
  const { configs, failures, disabled } = await discoverMcpConfigs(cwd);

  for (const { name, config, sourcePath } of configs) {
    const mcpResult = await MCP.create(name, config, sourcePath, signal);
    if (mcpResult.ok) {
      mcpList.push(mcpResult.data);
    } else {
      failures.push({
        name,
        reason: getErrorMessage(mcpResult.error),
        sourcePath,
      });
    }
  }

  emitFailedConfigs(eventEmitter, failures);
  return { servers: mcpList, failures, disabled };
}

interface McpParams {
  config: McpServerConfig;
  name: string;
  sourcePath: string;
  client: Client;
  transport: Transport;
  authProvider?: LocalFileOAuthProvider;
}

export class MCP extends EventEmitter {
  constructor(public readonly params: McpParams) {
    super();
  }

  /**
   * Wraps a request to the MCP server with OAuth retry-on-401 logic.
   *
   * Google's MCP servers respond 200 to the initial handshake even when
   * unauthenticated and only reject the actual JSON-RPC calls — meaning the
   * 401 happens here, not during `client.connect`. When it does, the SDK
   * triggers `redirectToAuthorization` (opens the browser, captures the code
   * in our provider) and then throws `UnauthorizedError`. We catch it,
   * complete the token exchange via `transport.finishAuth`, and retry once.
   */
  async withAuth<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (err) {
      if (
        !(err instanceof UnauthorizedError) ||
        !this.params.authProvider ||
        !(this.params.transport instanceof StreamableHTTPClientTransport)
      ) {
        throw err;
      }

      const code = await this.params.authProvider.waitForAuthorizationCode();
      await this.params.transport.finishAuth(code);
      return await operation();
    }
  }

  /**
   * Closes the transport before the client so a stdio child process is
   * terminated by its own transport and the client does not observe a
   * half-closed connection while shutting down.
   */
  async close(): Promise<void> {
    // Best-effort teardown: a failed close must not mask the next one or
    // abort the shutdown of the remaining servers.
    await Promise.allSettled([
      this.params.transport.close(),
      this.params.client.close(),
    ]);
  }

  static async create(
    name: string,
    config: McpServerConfig,
    sourcePath: string,
    signal: AbortSignal
  ): Promise<Result<MCP, unknown>> {
    try {
      const { transport, client, authProvider } = await this.makeTransport(
        name,
        config,
        signal
      );

      const mcp = new MCP({
        config,
        name,
        sourcePath,
        client,
        transport,
        authProvider,
      });

      return Result.Ok(mcp);
    } catch (err: unknown) {
      return Result.Error(err);
    }
  }

  private static async makeStdioTransport(
    config: McpServerCommandConfig,
    signal: AbortSignal
  ): Promise<{ client: Client; transport: StdioClientTransport }> {
    const transport = new StdioClientTransport({
      command: config.command,
      args: config.args,
      env: config.env,
      stderr: 'ignore',
    });
    const client = this.makeClient();
    await connectClient(client, transport, signal);

    return { client, transport };
  }

  private static makeClient(): Client {
    return new Client({
      name: AgentMetadata.NAME,
      title: AgentMetadata.TITLE,
      version: AgentMetadata.VERSION,
    });
  }

  private static async makeTransport(
    name: string,
    config: McpServerConfig,
    signal: AbortSignal
  ): Promise<{
    client: Client;
    transport: Transport;
    authProvider?: LocalFileOAuthProvider;
  }> {
    if ('command' in config) {
      return await this.makeStdioTransport(config, signal);
    }

    const authProvider = resolveOAuthConfig(name, config);
    const url = new URL(config.url);
    const fetchMiddleware = createMiddleware(async (next, input, init) => {
      const headers = new Headers(init?.headers);
      Object.entries(config.headers ?? {}).forEach(([key, value]) =>
        headers.set(key, value)
      );
      return next(input, { ...init, headers });
    });
    const fetchWithHeaders = applyMiddlewares(fetchMiddleware)(fetch);
    const transport =
      config.transport === McpUrlTransport.SSE
        ? new SSEClientTransport(url, { authProvider, fetch: fetchWithHeaders })
        : new StreamableHTTPClientTransport(url, {
            protocolVersion,
            authProvider,
            fetch: fetchWithHeaders,
          });
    const client = this.makeClient();
    try {
      await connectClient(client, transport, signal);
    } catch (err) {
      if (!(err instanceof UnauthorizedError) || !authProvider) {
        throw err;
      }

      // The transport's 401 handler has already invoked
      // `authProvider.redirectToAuthorization` (via `adaptOAuthProvider` →
      // `handleOAuthUnauthorized` → `auth()`), so the browser is open and our
      // local listener is running. We only need to wait for the code, exchange
      // it for tokens, and reconnect.
      Logger.global.debug(`[MCP ${name}] waiting for OAuth callback...`);
      const code = await authProvider.waitForAuthorizationCode();
      Logger.global.debug(
        `[MCP ${name}] received OAuth code, exchanging for tokens...`
      );
      try {
        await transport.finishAuth(code);
      } catch (exchangeError) {
        Logger.global.debug(
          `[MCP ${name}] token exchange failed:`,
          'error',
          exchangeError instanceof Error
            ? (exchangeError.stack ?? exchangeError.message)
            : exchangeError
        );
        throw exchangeError;
      }
      Logger.global.debug(`[MCP ${name}] tokens saved, reconnecting...`);

      // The original Client was closed when the initial handshake threw
      // (Client.connect catches the initialize error and calls close()), and
      // the transport's stream was aborted by the 401. Re-create both so the
      // retry starts from a clean state and picks up the freshly-saved tokens.
      const retryTransport =
        config.transport === McpUrlTransport.SSE
          ? new SSEClientTransport(url, { authProvider })
          : new StreamableHTTPClientTransport(url, {
              protocolVersion,
              authProvider,
            });
      const retryClient = this.makeClient();
      await connectClient(retryClient, retryTransport, signal);
      Logger.global.debug(`[MCP ${name}] authenticated and connected.`);
      return {
        client: retryClient,
        transport: retryTransport,
        authProvider,
      };
    }

    return { client, transport, authProvider };
  }
}

/**
 * Connects with a hard timeout so a server that never completes the MCP
 * handshake (e.g. a stdio server running in HTTP mode) cannot stall the
 * whole pipeline. Any connect failure — including a caller abort — closes
 * the transport; teardown after a successful connect is `MCP.close`.
 */
export async function connectClient(
  client: Client,
  transport: Transport,
  signal: AbortSignal,
  timeoutMs: number = CONNECT_TIMEOUT_MS
): Promise<void> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const connectPromise = client.connect(transport, {
    signal: AbortSignal.any([signal, timeout]),
  });
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeout.addEventListener(
      'abort',
      () =>
        reject(
          new Error(`MCP server did not connect within ${timeoutMs / 1000}s`)
        ),
      { once: true }
    );
  });

  connectPromise.catch(() => {});
  timeoutPromise.catch(() => {});

  try {
    await Promise.race([connectPromise, timeoutPromise]);
  } catch (err) {
    await Promise.allSettled([transport.close(), client.close()]);
    throw err;
  }
}

function resolveOAuthConfig(
  mcpName: string,
  config: McpServerConfig
): LocalFileOAuthProvider | undefined {
  if (!config.oauth?.enabled) return undefined;

  const { clientId, clientSecret } = config.oauth;

  return new LocalFileOAuthProvider(
    mcpName,
    clientId,
    clientSecret,
    config.oauth.scopes ?? []
  );
}

export function getMCPServer(name: string, mcpServers: MCP[]): MCP {
  const mcp = first(
    mcpServers.filter((server: MCP) => server.params.name === name)
  );

  if (isNil(mcp)) {
    throw new Error(`MCP "${name}" was not found`);
  }
  return mcp;
}

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MessageType } from '@eccentric-agent/utils';
import { EventName, eventOn, type AgentMessagePayload } from '../events';
// Deep import: this file is part of a vi.mock module graph, so it must not
// pull the whole __testutils__ barrel in.
import { mockSession } from '../__testutils__/session-fixtures';
import { createSessionEventEmitter } from '../session/session-event-emitter';

const { connectMock } = vi.hoisted(() => ({
  connectMock: vi.fn(),
}));

// MCP failures are announced on the process-wide bus through the session
// emitter, so the tests observe them with a bus listener.
const emitted: AgentMessagePayload[] = [];

vi.mock('@modelcontextprotocol/client', () => ({
  Client: class {
    connect = connectMock;
    async close(): Promise<void> {}
  },
  SSEClientTransport: class {
    async close(): Promise<void> {}
  },
  StreamableHTTPClientTransport: class {
    async close(): Promise<void> {}
  },
  UnauthorizedError: class extends Error {},
  createMiddleware: (middleware: unknown) => middleware,
  applyMiddlewares: () => (fetchFn: unknown) => fetchFn,
}));

vi.mock('@modelcontextprotocol/client/stdio', () => ({
  StdioClientTransport: class {
    async close(): Promise<void> {}
  },
}));

vi.mock('./oauth-provider', () => ({
  LocalFileOAuthProvider: class {},
}));

vi.mock('./discovery', async importOriginal => ({
  ...(await importOriginal<typeof import('./discovery')>()),
  discoverMcpConfigs: vi.fn(),
}));

import type { Client, Transport } from '@modelcontextprotocol/client';
import { discoverMcpConfigs, type DisabledMcpConfig } from './discovery';
import { type McpServerConfig, McpUrlTransport } from './models';
import { connectClient, loadMcpConfig, MCP } from './mcp';

const testCwd = '/project';
const session = mockSession();
const eventEmitter = createSessionEventEmitter(session.id);

function mockDiscoveredServers(
  servers: Record<string, McpServerConfig>,
  disabled: DisabledMcpConfig[] = []
): void {
  vi.mocked(discoverMcpConfigs).mockResolvedValue({
    configs: Object.entries(servers).map(([name, config]) => ({
      name,
      config,
      sourcePath: `${testCwd}/.agents/mcp.json`,
    })),
    failures: [],
    disabled,
  });
}

function hangingClient(): Client {
  return {
    connect: () => new Promise<void>(() => {}),
    close: vi.fn().mockResolvedValue(undefined),
  } as unknown as Client;
}

let cleanups = new DisposableStack();
beforeEach(() => {
  connectMock.mockReset();
  emitted.length = 0;
  cleanups.use(
    eventOn(EventName.AGENT_MESSAGE, event => emitted.push(event.detail))
  );
});

afterEach(() => {
  cleanups.dispose();
  cleanups = new DisposableStack();
});

describe('loadMcpConfig', () => {
  it('loads servers that connect and surfaces failures for the rest', async () => {
    mockDiscoveredServers({
      broken: { command: 'npx', args: [] },
      weather: {
        url: 'https://weather.example.com/mcp',
        transport: McpUrlTransport.HTTP,
      },
    });
    connectMock
      .mockRejectedValueOnce(new Error('connect failed'))
      .mockResolvedValue(undefined);

    const { servers, failures } = await loadMcpConfig(
      testCwd,
      new AbortController().signal,
      eventEmitter
    );

    expect(servers.map(server => server.params.name)).toEqual(['weather']);
    expect(servers[0]!.params.sourcePath).toBe(`${testCwd}/.agents/mcp.json`);
    expect(failures).toEqual([
      {
        name: 'broken',
        reason: 'connect failed',
        sourcePath: `${testCwd}/.agents/mcp.json`,
      },
    ]);
    const failureMessage = emitted
      .map(({ message }) => message as { content: string })
      .find(message => message.content.includes('broken'));
    expect(failureMessage).toMatchObject({
      type: MessageType.GENERIC,
      failure: true,
    });
  });

  it('registers a loaded server', async () => {
    mockDiscoveredServers({
      weather: {
        url: 'https://weather.example.com/mcp',
        transport: McpUrlTransport.HTTP,
      },
    });
    connectMock.mockResolvedValue(undefined);

    const { servers } = await loadMcpConfig(
      testCwd,
      new AbortController().signal,
      eventEmitter
    );

    expect(servers[0]).toBeInstanceOf(MCP);
    expect(servers[0]!.params.name).toBe('weather');
    expect(emitted).toHaveLength(0);
  });

  it('passes through the disabled list from discovery unchanged', async () => {
    const disabled: DisabledMcpConfig[] = [
      { name: 'jetbrains', sourcePath: `${testCwd}/.agents/mcp.json` },
      { name: 'figma', sourcePath: `${testCwd}/.agents/mcp.json` },
    ];
    mockDiscoveredServers(
      {
        weather: {
          url: 'https://weather.example.com/mcp',
          transport: McpUrlTransport.HTTP,
        },
      },
      disabled
    );
    connectMock.mockResolvedValue(undefined);

    const { disabled: passed } = await loadMcpConfig(
      testCwd,
      new AbortController().signal,
      eventEmitter
    );

    expect(passed).toEqual(disabled);
    expect(emitted).toHaveLength(0);
  });
});

describe('connectClient', () => {
  it('closes the transport and throws a descriptive error on timeout', async () => {
    const close = vi.fn().mockResolvedValue(undefined);
    const transport = { close } as unknown as Transport;

    await expect(
      connectClient(
        hangingClient(),
        transport,
        new AbortController().signal,
        10
      )
    ).rejects.toThrow('did not connect within');
    expect(close).toHaveBeenCalled();
  });

  it('does not close the transport when connect succeeds', async () => {
    const close = vi.fn();
    const transport = { close } as unknown as Transport;
    const client = {
      connect: vi.fn().mockResolvedValue(undefined),
    } as unknown as Client;

    await expect(
      connectClient(client, transport, new AbortController().signal, 10)
    ).resolves.toBeUndefined();
    expect(close).not.toHaveBeenCalled();
  });

  it('closes the transport and rethrows when the caller aborts', async () => {
    const controller = new AbortController();
    controller.abort();
    const client = {
      connect: (_transport: unknown, init: { signal: AbortSignal }) =>
        init.signal.aborted
          ? Promise.reject(new Error('aborted'))
          : Promise.resolve(),
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as Client;
    const close = vi.fn().mockResolvedValue(undefined);
    const transport = { close } as unknown as Transport;

    await expect(
      connectClient(client, transport, controller.signal, 10_000)
    ).rejects.toThrow('aborted');
    expect(close).toHaveBeenCalled();
  });
});

describe('MCP.close', () => {
  it('closes both the transport and the client', async () => {
    const transportClose = vi.fn().mockResolvedValue(undefined);
    const clientClose = vi.fn().mockResolvedValue(undefined);
    const mcp = new MCP({
      config: { url: 'https://example.com', transport: McpUrlTransport.HTTP },
      name: 'weather',
      sourcePath: `${testCwd}/.agents/mcp.json`,
      client: { close: clientClose } as unknown as Client,
      transport: { close: transportClose } as unknown as Transport,
    });

    await expect(mcp.close()).resolves.toBeUndefined();

    expect(transportClose).toHaveBeenCalledOnce();
    expect(clientClose).toHaveBeenCalledOnce();
  });

  it('still closes the client when closing the transport fails', async () => {
    const clientClose = vi.fn().mockResolvedValue(undefined);
    const mcp = new MCP({
      config: { url: 'https://example.com', transport: McpUrlTransport.HTTP },
      name: 'weather',
      sourcePath: `${testCwd}/.agents/mcp.json`,
      client: { close: clientClose } as unknown as Client,
      transport: {
        close: vi.fn().mockRejectedValue(new Error('transport close failed')),
      } as unknown as Transport,
    });

    await expect(mcp.close()).resolves.toBeUndefined();

    expect(clientClose).toHaveBeenCalledOnce();
  });
});

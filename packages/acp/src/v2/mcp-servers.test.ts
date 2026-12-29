import {
  client,
  type ClientContext,
  type McpServer,
} from '@agentclientprotocol/sdk/experimental/v2';
import { type SessionMcpServer } from '@eccentric-agent/core';
import {
  mockAgent,
  mockAgentInstance,
} from '@eccentric-agent/core/__testutils__/agent-fixtures';
import { describe, expect, it, vi } from 'vitest';
import { AcpV2 } from './acp';
import { TEST_CWD, connectOverPipe, initializeV2 } from '../__testutils__';

/** What the factory saw and what the instance registry was asked to load. */
interface RecordedAgent {
  mcpServers?: SessionMcpServer[];
  loadCalls: SessionMcpServer[][];
}

function makeHarness(): {
  acp: AcpV2;
  client: ClientContext;
  recorded: RecordedAgent[];
  close: () => void;
} {
  const recorded: RecordedAgent[] = [];
  const acp = new AcpV2({
    agentFactory: props => {
      const recordedAgent: RecordedAgent = {
        mcpServers: props.mcpServers,
        loadCalls: [],
      };
      recorded.push(recordedAgent);
      const instance = mockAgentInstance(mockAgent(props), {
        mcpServers: props.mcpServers,
      });
      // MCP loading lives on the instance registry now; record the extra
      // servers it is initialized with instead of spawning real processes.
      vi.spyOn(instance.mcpRegistry, 'initialize').mockImplementation(
        ({ extraServers }) => {
          recordedAgent.loadCalls.push(extraServers ?? []);
          return Promise.resolve({ failures: [] });
        }
      );
      return instance;
    },
  });

  const pipe = connectOverPipe(acp, client({ name: 'test-client' }));

  return {
    acp,
    client: pipe.connection.agent,
    recorded,
    close: pipe.close,
  };
}

describe('session/new MCP servers', () => {
  it('maps a stdio server into the factory props and loads it for the session', async () => {
    const { client, recorded } = makeHarness();
    await initializeV2(client);

    await client.request('session/new', {
      cwd: TEST_CWD,
      mcpServers: [
        {
          type: 'stdio',
          name: 'fixture',
          command: '/usr/local/bin/fixture-mcp',
          args: ['--serve'],
          env: [{ name: 'FIXTURE_TOKEN', value: 'secret' }],
        },
      ],
    });

    expect(recorded[0]?.mcpServers).toEqual([
      {
        name: 'fixture',
        config: {
          command: '/usr/local/bin/fixture-mcp',
          args: ['--serve'],
          env: { FIXTURE_TOKEN: 'secret' },
        },
      },
    ]);
    expect(recorded[0]?.loadCalls).toEqual([
      [
        {
          name: 'fixture',
          config: {
            command: '/usr/local/bin/fixture-mcp',
            args: ['--serve'],
            env: { FIXTURE_TOKEN: 'secret' },
          },
        },
      ],
    ]);
  });

  it('maps an http server with headers into the factory props and loads it for the session', async () => {
    const { client, recorded } = makeHarness();
    await initializeV2(client);

    await client.request('session/new', {
      cwd: TEST_CWD,
      mcpServers: [
        {
          type: 'http',
          name: 'remote',
          url: 'https://mcp.example.com',
          headers: [{ name: 'Authorization', value: 'Bearer fixture-token' }],
        },
      ],
    });

    expect(recorded[0]?.mcpServers).toEqual([
      {
        name: 'remote',
        config: {
          url: 'https://mcp.example.com',
          transport: 'http',
          headers: { Authorization: 'Bearer fixture-token' },
        },
      },
    ]);
    expect(recorded[0]?.loadCalls).toEqual([
      [
        {
          name: 'remote',
          config: {
            url: 'https://mcp.example.com',
            transport: 'http',
            headers: { Authorization: 'Bearer fixture-token' },
          },
        },
      ],
    ]);
  });

  it('rejects an sse server with -32602', async () => {
    const { client, recorded } = makeHarness();
    await initializeV2(client);

    // v2's schema has no `sse` variant, so the wire payload is typed through
    // the server union the way an untyped client would send it. The rejection
    // comes from the SDK's `assertSupportedMcpServers`, which gates on the
    // advertised capabilities before `toSessionMcpServers` ever runs.
    const sseServer = {
      type: 'sse',
      name: 'remote',
      url: 'https://mcp.example.com',
      headers: [],
    } as McpServer;

    await expect(
      client.request('session/new', {
        cwd: TEST_CWD,
        mcpServers: [sseServer],
      })
    ).rejects.toMatchObject({ code: -32602 });

    expect(recorded).toHaveLength(0);
  });

  it('rejects a stdio server with a relative command with -32602', async () => {
    const { client, recorded } = makeHarness();
    await initializeV2(client);

    await expect(
      client.request('session/new', {
        cwd: TEST_CWD,
        mcpServers: [
          {
            type: 'stdio',
            name: 'fixture',
            command: 'npx',
          },
        ],
      })
    ).rejects.toMatchObject({ code: -32602 });

    expect(recorded).toHaveLength(0);
  });

  it('rejects a repeated server name with -32602', async () => {
    const { client, recorded } = makeHarness();
    await initializeV2(client);

    await expect(
      client.request('session/new', {
        cwd: TEST_CWD,
        mcpServers: [
          { type: 'stdio', name: 'fixture', command: '/bin/one' },
          { type: 'stdio', name: 'fixture', command: '/bin/two' },
        ],
      })
    ).rejects.toMatchObject({ code: -32602 });

    expect(recorded).toHaveLength(0);
  });

  it('loads no client servers when the client passes none', async () => {
    const { client, recorded } = makeHarness();
    await initializeV2(client);

    await client.request('session/new', { cwd: TEST_CWD, mcpServers: [] });

    expect(recorded[0]?.mcpServers).toEqual([]);
    expect(recorded[0]?.loadCalls).toEqual([[]]);
  });

  it('advertises the stdio and http MCP transports', async () => {
    const { client } = makeHarness();

    const response = await client.request('initialize', {
      protocolVersion: 2,
      info: { name: 'test-client', version: '1.0.0' },
    });

    expect(response.capabilities?.session?.mcp).toEqual({
      stdio: {},
      http: {},
    });
  });
});

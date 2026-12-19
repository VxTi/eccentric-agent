import { EventEmitter } from 'node:events';
import {
  client,
  type ClientApp,
  type ClientContext,
  type AnyMessage,
  type McpServer,
} from '@agentclientprotocol/sdk/experimental/v2';
import { type Agent, type SessionMcpServer } from '@eccentric-agent/core';
import { type FilePath } from '@eccentric-agent/utils';
import { describe, expect, it } from 'vitest';
import { AcpV2 } from './acp';

const TEST_CWD = '/tmp/acp-mcp-test-cwd';

class RecordingAgent extends EventEmitter {
  readonly sessionId = crypto.randomUUID();
  readonly mcpServers?: SessionMcpServer[];
  readonly loadCalls: SessionMcpServer[][] = [];

  constructor(props: { mcpServers?: SessionMcpServer[] }) {
    super();
    this.mcpServers = props.mcpServers;
  }

  // `session/new` reads the advertised command list and config options from
  // the agent surface.
  get model(): { id: string; label: string } {
    return { id: 'fake-model', label: 'Fake model' };
  }

  get reasoningEffort(): string {
    return 'medium';
  }

  get autoApprove(): boolean {
    return false;
  }

  get skills(): [] {
    return [];
  }

  get streaming(): boolean {
    return false;
  }

  loadMcpServers(): Promise<boolean> {
    this.loadCalls.push(this.mcpServers ?? []);
    return Promise.resolve(true);
  }

  loadSkills(): Promise<boolean> {
    return Promise.resolve(true);
  }

  async submitMessage(
    _message: string,
    _options?: { referencedFiles?: FilePath[] }
  ): Promise<void> {}

  cancelStreaming(): void {}
}

function makeHarness(): {
  acp: AcpV2;
  agent: ClientContext;
  recorded: RecordingAgent[];
  close: () => void;
} {
  const recorded: RecordingAgent[] = [];
  const acp = new AcpV2({
    agentFactory: props => {
      const fake = new RecordingAgent(props);
      recorded.push(fake);
      return fake as unknown as Agent;
    },
  });

  let agentInputController!: ReadableStreamDefaultController<AnyMessage>;
  const agentInput = new ReadableStream<AnyMessage>({
    start: controller => {
      agentInputController = controller;
    },
  });
  const clientInput = new TransformStream<AnyMessage, AnyMessage>();
  const clientInputWriter = clientInput.writable.getWriter();
  const agentOutput = new WritableStream<AnyMessage>({
    write: chunk => clientInputWriter.write(chunk),
  });
  const clientOutput = new WritableStream<AnyMessage>({
    write: chunk => agentInputController.enqueue(chunk),
  });
  acp.connect({ writable: agentOutput, readable: agentInput });
  const clientApp: ClientApp = client({ name: 'test-client' });
  const connection = clientApp.connect({
    writable: clientOutput,
    readable: clientInput.readable,
  });

  return {
    acp,
    agent: connection.agent,
    recorded,
    close: () => {
      try {
        agentInputController.close();
      } catch {
        // Already torn down.
      }
    },
  };
}

async function initialize(agent: ClientContext): Promise<void> {
  await agent.request('initialize', {
    protocolVersion: 2,
    info: { name: 'test-client', version: '1.0.0' },
  });
}

describe('session/new MCP servers', () => {
  it('maps a stdio server into the factory props and loads it for the session', async () => {
    const { agent, recorded } = makeHarness();
    await initialize(agent);

    await agent.request('session/new', {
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
    const { agent, recorded } = makeHarness();
    await initialize(agent);

    await agent.request('session/new', {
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
    const { agent, recorded } = makeHarness();
    await initialize(agent);

    // v2's schema has no `sse` variant, so the wire payload is typed through
    // the server union the way an untyped client would send it. The rejection
    // comes from the SDK's `assertSupportedMcpServers`, which gates on the
    // advertised capabilities before `toSessionMcpServers` ever runs.
    const sseServer = {
      type: 'sse',
      name: 'remote',
      url: 'https://mcp.example.com',
      headers: [],
    } as unknown as McpServer;

    await expect(
      agent.request('session/new', {
        cwd: TEST_CWD,
        mcpServers: [sseServer],
      })
    ).rejects.toMatchObject({ code: -32602 });

    expect(recorded).toHaveLength(0);
  });

  it('rejects a stdio server with a relative command with -32602', async () => {
    const { agent, recorded } = makeHarness();
    await initialize(agent);

    await expect(
      agent.request('session/new', {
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
    const { agent, recorded } = makeHarness();
    await initialize(agent);

    await expect(
      agent.request('session/new', {
        cwd: TEST_CWD,
        mcpServers: [
          { type: 'stdio', name: 'fixture', command: '/bin/one' },
          { type: 'stdio', name: 'fixture', command: '/bin/two' },
        ],
      })
    ).rejects.toMatchObject({ code: -32602 });

    expect(recorded).toHaveLength(0);
  });

  it('does not load MCP servers when the client passes none', async () => {
    const { agent, recorded } = makeHarness();
    await initialize(agent);

    await agent.request('session/new', { cwd: TEST_CWD, mcpServers: [] });

    expect(recorded[0]?.mcpServers).toEqual([]);
    expect(recorded[0]?.loadCalls).toEqual([]);
  });

  it('advertises the stdio and http MCP transports', async () => {
    const { agent } = makeHarness();

    const response = await agent.request('initialize', {
      protocolVersion: 2,
      info: { name: 'test-client', version: '1.0.0' },
    });

    expect(response.capabilities?.session?.mcp).toEqual({
      stdio: {},
      http: {},
    });
  });
});

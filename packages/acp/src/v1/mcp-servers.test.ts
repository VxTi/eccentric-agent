import type { AgentInstance, SessionMcpServer } from '@eccentric-agent/core';
import type { FilePath } from '@eccentric-agent/utils';
import { client, type ClientContext } from '@agentclientprotocol/sdk';
import { EventEmitter } from 'node:events';
import { mockSession } from '@eccentric-agent/core/__testutils__';
import { describe, expect, it } from 'vitest';
import { AcpV1 } from './acp';
import { connectOverPipe } from '../__testutils__';

const TEST_CWD = '/tmp/acp-mcp-test-cwd';

class RecordingAgent extends EventEmitter {
  readonly sessionId = crypto.randomUUID();
  readonly session = mockSession({ sessionId: this.sessionId });
  readonly mcpServers?: SessionMcpServer[];
  readonly loadCalls: SessionMcpServer[][] = [];

  constructor(props: { mcpServers?: SessionMcpServer[] }) {
    super();
    this.mcpServers = props.mcpServers;
  }

  // `session/new` reads the advertised command list and config options from
  // the agent surface.
  get model(): { id: string; label: string } {
    return { id: 'mock-model', label: 'Mock model' };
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
  agent: ClientContext;
  recorded: RecordingAgent[];
  close: () => void;
} {
  const recorded: RecordingAgent[] = [];
  const acp = new AcpV1({
    agentFactory: props => {
      const mock = new RecordingAgent(props);
      recorded.push(mock);
      return { agent: mock, session: mock.session } as unknown as AgentInstance;
    },
  });

  const pipe = connectOverPipe(acp, client({ name: 'test-client' }));

  return {
    agent: pipe.connection.agent,
    recorded,
    close: pipe.close,
  };
}

async function initialize(agent: ClientContext): Promise<void> {
  await agent.request('initialize', {
    protocolVersion: 1,
    clientInfo: { name: 'test-client', version: '1.0.0' },
    clientCapabilities: {},
  });
}

describe('session/new MCP servers', () => {
  it('maps an sse server into the factory props and loads it for the session', async () => {
    const { agent, recorded, close } = makeHarness();
    await initialize(agent);

    await agent.request('session/new', {
      cwd: TEST_CWD,
      mcpServers: [
        {
          type: 'sse',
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
          transport: 'sse',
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
            transport: 'sse',
            headers: { Authorization: 'Bearer fixture-token' },
          },
        },
      ],
    ]);
    close();
  });
});

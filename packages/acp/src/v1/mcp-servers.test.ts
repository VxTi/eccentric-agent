import { type Agent, type SessionMcpServer } from '@eccentric-agent/core';
import { client, type ClientContext } from '@agentclientprotocol/sdk';
import { mockAgentInstance } from '@eccentric-agent/core/__testutils__/agent-fixtures';
import {
  MockAgent,
  type MockAgentProps,
} from '@eccentric-agent/core/__testutils__/mock-agent';
import { describe, expect, it, vi } from 'vitest';
import { AcpV1 } from './acp';
import { TEST_CWD, connectOverPipe, initializeV1 } from '../__testutils__';

class RecordingAgent extends MockAgent {
  readonly mcpServers?: SessionMcpServer[];
  readonly loadCalls: SessionMcpServer[][] = [];

  constructor(props: MockAgentProps & { mcpServers?: SessionMcpServer[] }) {
    super(props);
    this.mcpServers = props.mcpServers;
  }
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
      const instance = mockAgentInstance(mock as unknown as Agent, {
        mcpServers: props.mcpServers,
      });
      // MCP loading lives on the instance registry now; record the extra
      // servers it is initialized with instead of spawning real processes.
      vi.spyOn(instance.mcpRegistry, 'initialize').mockImplementation(
        ({ extraServers }) => {
          mock.loadCalls.push(extraServers ?? []);
          return Promise.resolve({ failures: [] });
        }
      );
      return instance;
    },
  });

  const pipe = connectOverPipe(acp, client({ name: 'test-client' }));

  return {
    agent: pipe.connection.agent,
    recorded,
    close: pipe.close,
  };
}

describe('session/new MCP servers', () => {
  it('maps an sse server into the factory props and loads it for the session', async () => {
    const { agent, recorded, close } = makeHarness();
    await initializeV1(agent, {});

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

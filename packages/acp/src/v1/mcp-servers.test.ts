import { type SessionMcpServer } from '@eccentric-agent/core';
import { describe, expect, it, vi } from 'vitest';
import { makeAcpV1Harness } from '../__testutils__/acp-fixtures';
import { TEST_CWD, initializeV1 } from '../__testutils__';

/** What the factory saw and what the instance registry was asked to load. */
interface RecordedAgent {
  mcpServers?: SessionMcpServer[];
  loadCalls: SessionMcpServer[][];
}

function makeRecordedHarness() {
  const recorded: RecordedAgent[] = [];
  const { agent, close } = makeAcpV1Harness({
    instanceUpdates: props => ({ mcpServers: props.mcpServers }),
    configureInstance: (instance, props) => {
      const recordedAgent: RecordedAgent = {
        mcpServers: props.mcpServers,
        loadCalls: [],
      };
      recorded.push(recordedAgent);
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

  return { agent, recorded, close };
}

describe('session/new MCP servers', () => {
  it('maps an sse server into the factory props and loads it for the session', async () => {
    const { agent, recorded, close } = makeRecordedHarness();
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

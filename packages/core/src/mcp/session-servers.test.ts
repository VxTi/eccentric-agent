import { beforeEach, describe, expect, it } from 'vitest';
import {
  mockFs,
  resetMockFs,
} from '@eccentric-agent/utils/__testutils__/mock-fs';
import { Agent } from '../agent';
import { NotifierChannel } from '../events/notifier';
import type { SessionId } from '../session/session';
import { listMcpTools } from '../tools/tool-registry/mcp';
import { type ToolChannelParams } from '../tools/tool-definition';
import { mockSession } from '../__testutils__';
import { getMCPServer } from './mcp';
import { type SessionMcpServer } from './registry';

const TEST_CWD = '/tmp/session-mcp-test';

/** A minimal stdio MCP server: answers `initialize` and `tools/list`, exposing
 *  its own pid as the only tool name so tests can observe the child process. */
const FIXTURE_SERVER_SCRIPT = `
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });
const send = message => process.stdout.write(JSON.stringify(message) + '\\n');
rl.on('line', line => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (message.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: {
        protocolVersion: '2025-11-25',
        capabilities: { tools: {} },
        serverInfo: { name: 'fixture', version: '1.0.0' },
      },
    });
  } else if (message.method === 'tools/list') {
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: {
        tools: [{
          name: 'pid_' + process.pid,
          description: 'env ' + (process.env.FIXTURE_MCP_TOKEN ?? 'missing'),
          inputSchema: { type: 'object', properties: {} },
        }],
      },
    });
  }
});
`;

function fixtureServer(): SessionMcpServer {
  return {
    name: 'fixture',
    config: {
      command: process.execPath,
      args: ['-e', FIXTURE_SERVER_SCRIPT],
      env: { FIXTURE_MCP_TOKEN: 'token-123' },
    },
  };
}

function toolPid(toolName: string): number {
  const pid = Number(toolName.replace(/^pid_/, ''));
  if (!Number.isInteger(pid) || pid <= 0) {
    throw new Error(`unexpected tool name ${toolName}`);
  }
  return pid;
}

const channel = new NotifierChannel<ToolChannelParams>(
  'test',
  mockSession({ sessionId: 'test-session' as SessionId }),
  () => {}
);
const signal = new AbortController().signal;

async function listFixtureTools(agent: Agent): Promise<{
  name: string;
  description?: string;
}> {
  const result = await listMcpTools.handle({
    input: { mcpServer: 'fixture' },
    channel,
    signal,
    agent,
  });
  if (!result.ok) throw new Error('listMcpTools failed');
  const [tool] = result.data.data.tools;
  if (tool === undefined) throw new Error('no tools listed');
  return tool;
}

async function waitForProcessExit(pid: number): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error(`process ${pid} is still running`);
}

beforeEach(() => {
  resetMockFs();
});

describe('agent-scoped MCP servers', () => {
  it('starts a stdio server passed to the agent and lists its tools via mcp-list-tools', async () => {
    const agent = new Agent({
      signal: new AbortController().signal,
      cwd: TEST_CWD,
      mcpServers: [fixtureServer()],
    });

    expect(await agent.loadMcpServers()).toBe(true);

    const server = getMCPServer('fixture', agent.mcpRegistry.servers);
    expect(server.params.sourcePath).toBe('session');

    const tool = await listFixtureTools(agent);
    expect(tool.description).toBe('env token-123');
    expect(toolPid(tool.name)).toBeGreaterThan(0);
  });

  it('does not expose the server to an agent created without it', async () => {
    const withServer = new Agent({
      signal: new AbortController().signal,
      cwd: TEST_CWD,
      mcpServers: [fixtureServer()],
    });
    const withoutServer = new Agent({
      signal: new AbortController().signal,
      cwd: TEST_CWD,
    });

    await withServer.loadMcpServers();
    await withoutServer.loadMcpServers();

    expect(
      withServer.mcpRegistry.servers.map(server => server.params.name)
    ).toContain('fixture');
    expect(
      withoutServer.mcpRegistry.servers.map(server => server.params.name)
    ).not.toContain('fixture');
  });

  it('stops the server process when the agent is torn down', async () => {
    const controller = new AbortController();
    const agent = new Agent({
      signal: controller.signal,
      cwd: TEST_CWD,
      mcpServers: [fixtureServer()],
    });

    await agent.loadMcpServers();
    const pid = toolPid((await listFixtureTools(agent)).name);

    controller.abort();

    await waitForProcessExit(pid);
  });

  it('leaves the user’s global MCP config untouched', async () => {
    const agent = new Agent({
      signal: new AbortController().signal,
      cwd: TEST_CWD,
      mcpServers: [fixtureServer()],
    });

    await agent.loadMcpServers();

    expect(
      [...mockFs.files.keys()].filter(filePath => filePath.endsWith('mcp.json'))
    ).toEqual([]);
    expect(mockFs.writeFileSync).not.toHaveBeenCalled();
    expect(mockFs.appendFileSync).not.toHaveBeenCalled();
  });
});

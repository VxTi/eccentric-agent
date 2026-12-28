import { beforeEach, describe, expect, it } from 'vitest';
import {
  mockFs,
  resetMockFs,
} from '@eccentric-agent/utils/__testutils__/mock-fs';
import { createAgentInstance, type AgentInstance } from '../agent-instance';
import { listMcpTools } from '../tools/tool-registry/mcp';
import type { ToolContext } from '../tools/common';
import { mockToolContext } from '../__testutils__/tool-fixtures';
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

const toolContextBase = mockToolContext();

function buildToolContext(instance: AgentInstance): ToolContext {
  return {
    ...toolContextBase,
    host: {
      ...toolContextBase.host,
      mcpServers: instance.mcpRegistry.servers,
    },
  };
}

async function listFixtureTools(instance: AgentInstance): Promise<{
  name: string;
  description?: string;
}> {
  const result = await listMcpTools.handle({
    input: { mcpServer: 'fixture' },
    toolContext: buildToolContext(instance),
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
    const instance = createAgentInstance({
      cwd: TEST_CWD,
      lifetimeController: new AbortController(),
      mcpServers: [fixtureServer()],
    });

    expect(await instance.loadMcpServers()).toBe(true);

    const server = getMCPServer('fixture', instance.mcpRegistry.servers);
    expect(server.params.sourcePath).toBe('session');

    const tool = await listFixtureTools(instance);
    expect(tool.description).toBe('env token-123');
    expect(toolPid(tool.name)).toBeGreaterThan(0);
  });

  it('does not expose the server to an agent created without it', async () => {
    const withServer = createAgentInstance({
      cwd: TEST_CWD,
      lifetimeController: new AbortController(),
      mcpServers: [fixtureServer()],
    });
    const withoutServer = createAgentInstance({
      cwd: TEST_CWD,
      lifetimeController: new AbortController(),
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
    const instance = createAgentInstance({
      cwd: TEST_CWD,
      lifetimeController: controller,
      mcpServers: [fixtureServer()],
    });

    await instance.loadMcpServers();
    const pid = toolPid((await listFixtureTools(instance)).name);

    controller.abort();

    await waitForProcessExit(pid);
  });

  it('leaves the user’s global MCP config untouched', async () => {
    const instance = createAgentInstance({
      cwd: TEST_CWD,
      lifetimeController: new AbortController(),
      mcpServers: [fixtureServer()],
    });

    await instance.loadMcpServers();

    expect(
      [...mockFs.files.keys()].filter(filePath => filePath.endsWith('mcp.json'))
    ).toEqual([]);
    expect(mockFs.writeFileSync).not.toHaveBeenCalled();
    expect(mockFs.appendFileSync).not.toHaveBeenCalled();
  });
});

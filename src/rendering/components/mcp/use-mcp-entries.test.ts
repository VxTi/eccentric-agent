import type {
  DisabledMcpConfig,
  McpInitFailure,
} from '../../../lib/agent/mcp/discovery';
import type { MCP, McpTool } from '../../../lib/agent/mcp/mcp';
import { describe, expect, it, vi } from 'vitest';

/**
 * The hook module reaches the agent through the hooks barrel, whose members
 * pull in the whole agent graph — where a circular import crashes class
 * evaluation when it is entered from a unit test. Only the pure entry builder
 * is exercised here, so both of its runtime dependencies are stubbed.
 */
vi.mock('../../hooks', () => ({ useAgent: () => ({ agent: {} }) }));

vi.mock(
  '../../../lib/agent/tools/tool-registry/mcp/mcp-tool-discovery',
  () => ({ listMcpTools: vi.fn() })
);

import { buildMcpEntries, type McpServerEntry } from './use-mcp-entries';

const weatherMcp = { params: { name: 'weather' } } as unknown as MCP;
const searchMcp = { params: { name: 'search' } } as unknown as MCP;

const forecastTool = {
  name: 'get_forecast',
  description: 'Fetches the forecast',
} as McpTool;
const alertsTool = { name: 'get_alerts' } as McpTool;

const noFailuresOrDisabled = {
  failures: [] as McpInitFailure[],
  disabled: [] as DisabledMcpConfig[],
};

describe('buildMcpEntries', () => {
  it('lists loaded servers with their tools in registry order', async () => {
    const entries = await buildMcpEntries(
      { servers: [weatherMcp, searchMcp], ...noFailuresOrDisabled },
      mcp =>
        Promise.resolve(
          mcp === weatherMcp ? [forecastTool, alertsTool] : [alertsTool]
        )
    );

    expect(entries).toEqual<McpServerEntry[]>([
      { name: 'weather', status: 'loaded', tools: [forecastTool, alertsTool] },
      { name: 'search', status: 'loaded', tools: [alertsTool] },
    ]);
  });

  it('marks a server as failed when listing its tools rejects', async () => {
    const entries = await buildMcpEntries(
      { servers: [weatherMcp, searchMcp], ...noFailuresOrDisabled },
      mcp =>
        mcp === weatherMcp
          ? Promise.reject(new Error('list tools exploded'))
          : Promise.resolve([alertsTool])
    );

    expect(entries).toEqual<McpServerEntry[]>([
      {
        name: 'weather',
        status: 'failed',
        tools: [],
        failure: 'list tools exploded',
      },
      { name: 'search', status: 'loaded', tools: [alertsTool] },
    ]);
  });

  it('appends registry failures and disabled servers after the loaded ones', async () => {
    const failures: McpInitFailure[] = [
      { name: 'jetbrains', reason: 'connection refused' },
      { name: 'slack', reason: 'missing token' },
    ];
    const disabled: DisabledMcpConfig[] = [
      { name: 'linear' },
      { name: 'figma' },
    ];

    const entries = await buildMcpEntries(
      { servers: [weatherMcp], failures, disabled },
      () => Promise.resolve([forecastTool])
    );

    expect(entries).toEqual<McpServerEntry[]>([
      { name: 'weather', status: 'loaded', tools: [forecastTool] },
      {
        name: 'jetbrains',
        status: 'failed',
        tools: [],
        failure: 'connection refused',
      },
      { name: 'slack', status: 'failed', tools: [], failure: 'missing token' },
      { name: 'linear', status: 'disabled', tools: [] },
      { name: 'figma', status: 'disabled', tools: [] },
    ]);
  });
});

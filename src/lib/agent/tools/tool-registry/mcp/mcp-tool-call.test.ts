import { describe, expect, it } from 'vitest';
import type { AgentBase } from '../../../agent-base';
import { ConfigKey } from '../../../agent-base';
import type { MCP } from '../../../mcp/mcp';
import { ToolSelectionOption } from '../../tool-definition';
import { callMcpTool } from './mcp-tool-call';

function agentWithConfig(
  config: Record<string, unknown>,
  { autoApprove = false }: { autoApprove?: boolean } = {}
): AgentBase {
  const fakeMcp = {
    params: { name: 'github', config },
  } as unknown as MCP;
  return {
    mcpServers: [fakeMcp],
    getConfigValue: (key: ConfigKey, fallback: unknown) =>
      key === ConfigKey.AUTO_APPROVE ? autoApprove : fallback,
  } as unknown as AgentBase;
}

function approvalProps(toolName: string, agent: AgentBase) {
  return {
    input: { mcpServer: 'github', toolName },
    agent,
  } as Parameters<typeof callMcpTool.requiresApproval>[0];
}

describe('callMcpTool.requiresApproval', () => {
  it('requires approval for tools not in the autoApprove list', () => {
    const agent = agentWithConfig({
      url: 'https://x',
      autoApprove: ['list_issues'],
    });

    expect(
      callMcpTool.requiresApproval(approvalProps('list_commits', agent))
    ).toBe(true);
  });

  it('skips approval for tools in the autoApprove list', () => {
    const agent = agentWithConfig({
      url: 'https://x',
      autoApprove: ['list_issues'],
    });

    expect(
      callMcpTool.requiresApproval(approvalProps('list_issues', agent))
    ).toBe(false);
  });

  it('requires approval when the server config has no autoApprove list', () => {
    const agent = agentWithConfig({ url: 'https://x' });

    expect(
      callMcpTool.requiresApproval(approvalProps('list_issues', agent))
    ).toBe(true);
  });

  it('skips approval when the agent has auto-approve enabled', () => {
    const agent = agentWithConfig({ url: 'https://x' }, { autoApprove: true });

    expect(
      callMcpTool.requiresApproval(approvalProps('list_issues', agent))
    ).toBe(false);
  });

  it('skips approval for tools trusted via always-allow', () => {
    const agent = agentWithConfig({ url: 'https://x' });

    void callMcpTool.onOptionSelect({
      input: { mcpServer: 'github', toolName: 'list_commits' },
      option: ToolSelectionOption.ALWAYS_ALLOW,
    } as Parameters<typeof callMcpTool.onOptionSelect>[0]);

    expect(
      callMcpTool.requiresApproval(approvalProps('list_commits', agent))
    ).toBe(false);
  });
});

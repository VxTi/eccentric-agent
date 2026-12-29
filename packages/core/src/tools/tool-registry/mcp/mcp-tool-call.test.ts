import { describe, expect, it } from 'vitest';
import type { MCP } from '../../../mcp/mcp';
import { ConfigKey, type AgentConfigMap } from '../../../agent-base';
import type { ToolContext } from '../../../tools/common';
import { ToolSelectionOption } from '../../tool-definition';
import { mockToolContext } from '../../../__testutils__/tool-fixtures';
import { callMcpTool } from './mcp-tool-call';

function toolContextWith(
  config: Record<string, unknown>,
  { autoApprove = false }: { autoApprove?: boolean } = {}
): ToolContext {
  const mockMcp = {
    params: { name: 'github', config },
  } as unknown as MCP;
  const base = mockToolContext();
  return {
    ...base,
    agent: {
      ...base.agent,
      getConfigValue: <K extends keyof AgentConfigMap>(
        key: K,
        defaultValue: AgentConfigMap[K]
      ) =>
        key === ConfigKey.AUTO_APPROVE
          ? (autoApprove as AgentConfigMap[K])
          : defaultValue,
    },
    host: { ...base.host, mcpServers: [mockMcp] },
  };
}

function approvalProps(toolName: string, toolContext: ToolContext) {
  return {
    input: { mcpServer: 'github', toolName, arguments: {} },
    toolContext,
  };
}

describe('callMcpTool.requiresApproval', () => {
  it('requires approval for tools not in the autoApprove list', () => {
    const toolContext = toolContextWith({
      url: 'https://x',
      autoApprove: ['list_issues'],
    });

    expect(
      callMcpTool.requiresApproval(approvalProps('list_commits', toolContext))
    ).toBe(true);
  });

  it('skips approval for tools in the autoApprove list', () => {
    const toolContext = toolContextWith({
      url: 'https://x',
      autoApprove: ['list_issues'],
    });

    expect(
      callMcpTool.requiresApproval(approvalProps('list_issues', toolContext))
    ).toBe(false);
  });

  it('requires approval when the server config has no autoApprove list', () => {
    const toolContext = toolContextWith({ url: 'https://x' });

    expect(
      callMcpTool.requiresApproval(approvalProps('list_issues', toolContext))
    ).toBe(true);
  });

  it('skips approval when the agent has auto-approve enabled', () => {
    const toolContext = toolContextWith(
      { url: 'https://x' },
      { autoApprove: true }
    );

    expect(
      callMcpTool.requiresApproval(approvalProps('list_issues', toolContext))
    ).toBe(false);
  });

  it('skips approval for tools trusted via always-allow', () => {
    const toolContext = toolContextWith({ url: 'https://x' });

    void callMcpTool.onOptionSelect({
      input: { mcpServer: 'github', toolName: 'list_commits', arguments: {} },
      option: ToolSelectionOption.ALWAYS_ALLOW,
      toolContext,
    });

    expect(
      callMcpTool.requiresApproval(approvalProps('list_commits', toolContext))
    ).toBe(false);
  });
});

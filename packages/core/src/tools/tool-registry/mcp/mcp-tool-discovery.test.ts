import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MCP, McpTool } from '../../../mcp/mcp';
import type { ToolContext } from '../../../tools/common';
import { mockToolContext } from '../../../__testutils__/tool-fixtures';
import { discoverMcpTool } from './mcp-tool-discovery';

const decideMock = vi.hoisted(() => vi.fn());
const generateTextMock = vi.hoisted(() => vi.fn());

vi.mock('../../../inference', async importOriginal => ({
  ...(await importOriginal<typeof import('../../../inference')>()),
  decide: decideMock,
  generateText: generateTextMock,
}));

function tool(name: string, description?: string): McpTool {
  return { name, description } as McpTool;
}

function mcpServerWith(tools: McpTool[]): MCP {
  return {
    params: {
      name: 'github',
      client: {
        listTools: () => Promise.resolve({ tools, nextCursor: undefined }),
      },
    },
    withAuth: (operation: () => Promise<unknown>) => operation(),
  } as unknown as MCP;
}

function toolContextWith(server: MCP): ToolContext {
  const base = mockToolContext();
  return { ...base, host: { ...base.host, mcpServers: [server] } };
}

function choiceAnswer(choice: string, probability: number) {
  return {
    answers: {
      tool: {
        type: 'choice',
        choice,
        probabilities: { [choice]: probability },
      },
    },
  };
}

async function handle(
  input: { mcpServer: string; task: string },
  toolContext: ToolContext
) {
  const result = await discoverMcpTool.handle({ input, toolContext });
  if (!result.ok) throw new Error(result.error);
  return result.data.data;
}

describe('discoverMcpTool.handle', () => {
  beforeEach(() => {
    generateTextMock.mockRejectedValue(
      new Error('generateText must not be used for tool selection')
    );
  });

  afterEach(() => {
    decideMock.mockReset();
    generateTextMock.mockReset();
  });

  it('reports no tools when the server exposes none', async () => {
    const toolContext = toolContextWith(mcpServerWith([]));

    const result = await handle(
      { mcpServer: 'github', task: 'list issues' },
      toolContext
    );

    expect(result).toMatchObject({
      mcpServer: 'github',
      resolvedBy: 'none',
    });
    expect(result).not.toHaveProperty('toolName');
  });

  it('resolves the only tool without consulting the decision model', async () => {
    const toolContext = toolContextWith(
      mcpServerWith([tool('list_issues', 'Lists issues')])
    );

    const result = await handle(
      { mcpServer: 'github', task: 'list issues' },
      toolContext
    );

    expect(result).toMatchObject({
      toolName: 'list_issues',
      resolvedBy: 'only-tool',
    });
    expect(decideMock).not.toHaveBeenCalled();
  });

  it('resolves a tool referenced verbatim by name without consulting the decision model', async () => {
    const toolContext = toolContextWith(
      mcpServerWith([tool('list_issues'), tool('create_issue')])
    );

    const result = await handle(
      { mcpServer: 'github', task: 'use list_issues to fetch tickets' },
      toolContext
    );

    expect(result).toMatchObject({
      toolName: 'list_issues',
      resolvedBy: 'exact-name',
    });
    expect(decideMock).not.toHaveBeenCalled();
  });

  it('offers the tool catalog as choice criteria to the decision model', async () => {
    const tools = [tool('list_issues', 'Lists issues'), tool('create_issue')];
    decideMock.mockResolvedValue(choiceAnswer('list_issues', 0.9));
    const toolContext = toolContextWith(mcpServerWith(tools));

    await handle({ mcpServer: 'github', task: 'list issues' }, toolContext);

    const [options] = decideMock.mock.calls[0] as [
      { questions: { tool: { criteria: Record<string, unknown> } } },
    ];
    expect(Object.keys(options.questions.tool.criteria)).toEqual([
      'list_issues',
      'create_issue',
      '(none of these tools)',
    ]);
  });

  it('returns the decision-model selection when confidence is high', async () => {
    decideMock.mockResolvedValue(choiceAnswer('list_issues', 0.9));
    const toolContext = toolContextWith(
      mcpServerWith([tool('list_issues', 'Lists issues'), tool('create_issue')])
    );

    const result = await handle(
      { mcpServer: 'github', task: 'list issues' },
      toolContext
    );

    expect(result).toMatchObject({
      toolName: 'list_issues',
      description: 'Lists issues',
      resolvedBy: 'llm',
    });
    expect(result.reasoning).toContain('90%');
  });

  it('returns no match when decision-model confidence is below the threshold', async () => {
    decideMock.mockResolvedValue(choiceAnswer('list_issues', 0.4));
    const toolContext = toolContextWith(
      mcpServerWith([tool('list_issues', 'Lists issues'), tool('create_issue')])
    );

    const result = await handle(
      { mcpServer: 'github', task: 'list issues' },
      toolContext
    );

    expect(result).toMatchObject({ resolvedBy: 'none' });
    expect(result).not.toHaveProperty('toolName');
  });

  it('returns no match when the decision model picks the no-match option', async () => {
    decideMock.mockResolvedValue(choiceAnswer('(none of these tools)', 0.95));
    const toolContext = toolContextWith(
      mcpServerWith([tool('list_issues', 'Lists issues'), tool('create_issue')])
    );

    const result = await handle(
      { mcpServer: 'github', task: 'deploy to production' },
      toolContext
    );

    expect(result).toMatchObject({ resolvedBy: 'none' });
    expect(result).not.toHaveProperty('toolName');
  });
});

import {
  hasArrayLength,
  isEmptyArray,
  isNil,
  isNonEmptyString,
  isNotNil,
} from '@vxti/typed';
import * as z from 'zod';
import { Result } from '../../../../result';
import { type AgentBase } from '../../../agent-base';
import { generateText, TaskComplexity } from '../../../inference';
import { getMCPServer, type McpTool } from '../../../mcp/mcp';
import { createTool } from '../../tool-definition';

const inputSchema = z.object({
  mcpServer: z
    .string()
    .describe('Name of the MCP server to search for a matching tool in.'),
  task: z
    .string()
    .describe(
      'Natural-language description of what the agent wants to accomplish on this MCP server. Used to select the most appropriate tool.'
    ),
});

const outputSchema = z.object({
  mcpServer: z.string(),
  toolName: z
    .optional(z.string())
    .describe(
      'The name of the best-matching MCP tool, or null when no tool on this server is a plausible match for the task.'
    ),
  description: z.optional(z.string()),
  reasoning: z
    .string()
    .describe('Short explanation of why this tool was selected.'),
  resolvedBy: z.enum(['only-tool', 'exact-name', 'llm', 'none']),
});

const selectionSchema = z.object({
  toolName: z
    .string()
    .nullable()
    .describe(
      "The exact 'name' of the chosen tool from the provided list, or null if none plausibly fits."
    ),
  reasoning: z
    .string()
    .describe('Concise justification, one or two sentences.'),
});

async function listAllTools(
  mcpServer: string,
  agent: AgentBase
): Promise<McpTool[]> {
  const mcp = getMCPServer(mcpServer, agent.mcpServers);
  const all = new Map<string, McpTool>();

  let cursor: string | undefined;
  do {
    const { tools, nextCursor } = await mcp.withAuth(() =>
      mcp.params.client.listTools({ cursor })
    );
    tools.forEach(t => all.set(t.name, t));
    cursor = nextCursor;
  } while (isNotNil(cursor));

  return Array.from(all.values());
}

function findExactNameMatch(
  task: string,
  tools: McpTool[]
): McpTool | undefined {
  const haystack = task.toLowerCase();
  const candidates = tools.filter(t => haystack.includes(t.name.toLowerCase()));

  if (!hasArrayLength(candidates, 1)) return undefined;
  return candidates[0];
}

export const discoverMcpTool = createTool({
  internalName: 'discover_mcp_tool',
  name: 'Discover MCP tool',
  description:
    'Given a natural-language task and an MCP server, identify which tool on that server best fits the task. Use this before `call_mcp_tool` when you are unsure which tool to invoke. Returns the selected tool name and a short reasoning, or null when no tool is a plausible match.',
  inputSchema,
  outputSchema,
  quiet: true,

  async handle({ input: { mcpServer, task }, signal, agent }) {
    const tools = await listAllTools(mcpServer, agent);

    if (isEmptyArray(tools)) {
      return Result.Ok({
        data: {
          mcpServer,
          reasoning: `MCP server "${mcpServer}" exposes no tools.`,
          resolvedBy: 'none' as const,
        },
      });
    }

    if (hasArrayLength(tools, 1)) {
      const tool = tools[0];
      return Result.Ok({
        data: {
          mcpServer,
          toolName: tool.name,
          description: tool.description,
          reasoning: 'Only one tool is available on this server.',
          resolvedBy: 'only-tool' as const,
        },
      });
    }

    const exact = findExactNameMatch(task, tools);
    if (exact) {
      return Result.Ok({
        data: {
          mcpServer,
          toolName: exact.name,
          description: exact.description,
          reasoning: `Task references tool name "${exact.name}" verbatim.`,
          resolvedBy: 'exact-name' as const,
        },
      });
    }

    const catalog = tools
      .map(
        t =>
          `- ${t.name}: ${t.description?.trim().replace(/\s+/g, ' ') ?? '(no description)'}`
      )
      .join('\n');

    const { toolName, reasoning } = await generateText({
      complexity: TaskComplexity.SIMPLE,
      schema: selectionSchema,
      signal,
      systemPrompt:
        'You select the single best MCP tool for a given task. Choose only from the provided list. If no tool is a plausible match, return null. Never invent tool names.',
      prompt: `MCP server: ${mcpServer}\nTask: ${task}\n\nAvailable tools:${catalog}`,
    });

    const selected = isNonEmptyString(toolName)
      ? tools.find(t => t.name === toolName)
      : undefined;

    if (!selected) {
      return Result.Ok({
        data: {
          mcpServer,
          reasoning: isNonEmptyString(reasoning)
            ? reasoning
            : 'No tool on this server plausibly matches the task.',
          resolvedBy: 'none',
        },
      });
    }

    return Result.Ok({
      data: {
        mcpServer,
        toolName: selected.name,
        description: selected.description,
        reasoning,
        resolvedBy: 'llm',
      },
    });
  },

  inputToString: ({ input: { mcpServer, task } }) =>
    `Finding the best MCP tool in \`${mcpServer}\` for: ${task}`,

  outputToString({ output: { mcpServer, toolName, resolvedBy } }) {
    if (isNil(toolName)) {
      return `No matching tool found in \`${mcpServer}\``;
    }
    const suffix =
      resolvedBy === 'llm'
        ? ''
        : ` (resolved by ${resolvedBy.replace('-', ' ')})`;
    return `Selected MCP tool \`${toolName}\` from \`${mcpServer}\`${suffix}`;
  },
});

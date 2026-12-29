import type { McpTool } from '../../../mcp';
import { hasArrayLength, isEmptyArray, isNil, isNotNil } from '@vxti/typed';
import * as z from 'zod';
import { Result } from '@eccentric-agent/utils';
import { DECISION_MODEL_ID, decide } from '../../../inference';
import { getMcpToolServer, type McpToolServer } from '../../common';
import { createTool } from '../../tool-definition';

const DECISION_TIMEOUT_MS = 10_000;
const SELECTION_CONFIDENCE_THRESHOLD = 0.6;
/** Not a valid MCP tool name, so it can never collide with a real tool. */
const NO_MATCH_OPTION = '(none of these tools)';

export const discoverMcpTool = createTool({
  internalName: 'discover_mcp_tool',
  acpKind: 'search',
  name: 'Discover MCP tool',
  description:
    'Given a natural-language task and an MCP server, identify which tool on that server best fits the task. Use this before `call_mcp_tool` when you are unsure which tool to invoke. Returns the selected tool name and a short reasoning, or null when no tool is a plausible match.',

  get inputSchema() {
    return inputSchema;
  },
  get outputSchema() {
    return outputSchema;
  },

  quiet: true,

  async handle({ input: { mcpServer, task }, toolContext: { host, signal } }) {
    const tools = await listMcpServerTools(
      getMcpToolServer(mcpServer, host.mcpServers)
    );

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

    const selection = await selectToolWithDecisionModel({
      mcpServer,
      task,
      tools,
      signal,
    });

    if (!selection.tool || !isConfidentSelection(selection.probability)) {
      return Result.Ok({
        data: {
          mcpServer,
          reasoning: isNil(selection.tool)
            ? 'No tool on this server plausibly matches the task.'
            : `Decision model picked "${selection.tool.name}" at only ${formatConfidence(selection.probability)} confidence.`,
          resolvedBy: 'none',
        },
      });
    }

    return Result.Ok({
      data: {
        mcpServer,
        toolName: selection.tool.name,
        description: selection.tool.description,
        reasoning: `Selected by decision model with ${formatConfidence(selection.probability)} confidence.`,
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

interface DecisionSelection {
  tool: McpTool | undefined;
  probability: number | undefined;
}

interface SelectToolWithDecisionModelParams {
  mcpServer: string;
  task: string;
  tools: McpTool[];
  signal: AbortSignal;
}

function buildToolCatalog(tools: McpTool[]): Record<string, string | null> {
  return Object.fromEntries(
    tools.map(t => [t.name, t.description?.trim().replace(/\s+/g, ' ') ?? null])
  );
}

function formatConfidence(probability: number | undefined): string {
  return isNil(probability) ? 'unknown' : `${Math.round(probability * 100)}%`;
}

function isConfidentSelection(probability: number | undefined): boolean {
  // A provider that omits calibrated probabilities still returns a choice
  // constrained to the catalog, so an absent score passes rather than
  // failing every discovery call.
  return isNil(probability) || probability >= SELECTION_CONFIDENCE_THRESHOLD;
}

/**
 * Asks the decision model which tool best fits the task. The answer is
 * constrained to the catalog plus a no-match option, so the model cannot
 * invent tool names.
 */
async function selectToolWithDecisionModel({
  mcpServer,
  task,
  tools,
  signal,
}: SelectToolWithDecisionModelParams): Promise<DecisionSelection> {
  const { answers } = await decide({
    model: DECISION_MODEL_ID,
    state: `MCP server: ${mcpServer}\nTask: ${task}`,
    questions: {
      tool: {
        type: 'choice' as const,
        instructions:
          'Which tool on this MCP server best fits the task? Choose the no-match option when nothing plausibly fits.',
        criteria: {
          ...buildToolCatalog(tools),
          [NO_MATCH_OPTION]:
            'No tool on this server plausibly matches the task.',
        },
      },
    },
    abortSignal: AbortSignal.any([
      signal,
      AbortSignal.timeout(DECISION_TIMEOUT_MS),
    ]),
    providerOptions: {
      gateway: { zeroDataRetention: true },
    },
  });

  const answer = answers.tool;
  return {
    tool: tools.find(t => t.name === answer.choice),
    probability: answer.probabilities?.[answer.choice],
  };
}

export async function listMcpServerTools(
  mcpServer: McpToolServer
): Promise<McpTool[]> {
  const all = new Map<string, McpTool>();

  let cursor: string | undefined;
  do {
    const { tools, nextCursor } = await mcpServer.withAuth(() =>
      mcpServer.params.client.listTools({ cursor })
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

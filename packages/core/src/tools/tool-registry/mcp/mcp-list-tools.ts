import type { McpTool } from '../../../mcp';
import { compact, isNonEmptyString, isNotNil } from '@vxti/typed';
import * as z from 'zod';
import { Result } from '@eccentric-agent/utils';
import { getMcpToolServer } from '../../common';
import { createTool } from '../../tool-definition';

export const listMcpTools = createTool({
  internalName: 'list_mcp_tools',
  acpKind: 'search',
  name: 'List MCP tools',
  description:
    "List tools available on a given MCP (Model Context Protocol) server. Call without 'toolName' to get a compact list of tool names and descriptions. Call again with a specific 'toolName' to retrieve that tool's full input/output schemas (as JSON-encoded strings) before invoking it via 'call_mcp_tool'.",
  get inputSchema() {
    return inputSchema;
  },
  get outputSchema() {
    return outputSchema;
  },

  async handle({ input: { mcpServer, toolName }, toolContext: { host } }) {
    const mcp = getMcpToolServer(mcpServer, host.mcpServers);
    const allTools = new Map<string, McpTool>();

    let cursor: string | undefined;

    do {
      const { tools, nextCursor } = await mcp.withAuth(() =>
        mcp.params.client.listTools({ cursor })
      );
      tools.forEach(t => allTools.set(t.name, t));

      cursor = nextCursor;
    } while (isNotNil(cursor));

    if (isNotNil(toolName)) {
      const tool = allTools.get(toolName);
      return Result.Ok({
        data: {
          mcpServer,
          tools: compact([
            isNotNil(tool)
              ? {
                  name: tool.name,
                  description: tool.description,
                  inputSchema: JSON.stringify(tool.inputSchema),
                  outputSchema: tool.outputSchema
                    ? JSON.stringify(tool.outputSchema)
                    : undefined,
                }
              : undefined,
          ]),
        },
      });
    }

    return Result.Ok({
      data: {
        mcpServer,
        tools: Array.from(allTools.values()).map(tool => ({
          name: tool.name,
          description: tool.description,
        })),
      },
    });
  },

  inputToString({ input: { mcpServer, toolName } }) {
    return isNonEmptyString(toolName)
      ? `Retrieving schema for MCP tool \`${toolName}\` in \`${mcpServer}\``
      : `Viewing available MCP tools in \`${mcpServer}\``;
  },

  outputToString({ output: { mcpServer, tools } }) {
    return `Found \`${tools.length}\` tool${tools.length === 1 ? '' : 's'} in \`${mcpServer}\``;
  },
});

const inputSchema = z.object({
  mcpServer: z
    .string()
    .describe(
      'The name of the MCP server to list the tools in. This server is initially provided'
    ),
  toolName: z
    .string()
    .optional()
    .describe(
      'Optional name of a specific tool. When set, the full input/output schemas for that tool are returned. When omitted, only tool names and descriptions are returned.'
    ),
});

const summaryToolSchema = z.object({
  name: z.string(),
  description: z.optional(z.string()),
});

const detailedToolSchema = z.object({
  name: z.string(),
  description: z.optional(z.string()),
  inputSchema: z.string(),
  outputSchema: z.optional(z.string()),
});

const outputSchema = z.object({
  mcpServer: z.string(),
  tools: z.array(z.union([detailedToolSchema, summaryToolSchema])),
});

import { isNonEmptyArray } from '@vxti/typed';
import { Result } from '@eccentric-agent/utils';
import { getMcpToolServer } from '../../common';
import * as z from 'zod';
import { createTool, ToolSelectionOption } from '../../tool-definition';
import { ConfigKey } from '../../../agent-base';

export const callMcpTool = createTool({
  internalName: 'call_mcp_tool',
  acpKind: 'execute',
  name: 'Call MCP tool',
  description:
    "Invoke a tool on a given MCP (Model Context Protocol) server. If you're not certain the tool exists, call the 'list_mcp_tools' tool first.",

  get inputSchema() {
    return inputSchema;
  },
  get outputSchema() {
    return outputSchema;
  },

  handle: async ({
    input: { mcpServer, toolName, arguments: args },
    toolContext: { host, signal },
  }) => {
    const mcp = getMcpToolServer(mcpServer, host.mcpServers);

    const result = await mcp.withAuth(() =>
      mcp.params.client.callTool(
        { name: toolName, arguments: args },
        { signal }
      )
    );

    if (result.isError) {
      return Result.Error(JSON.stringify(result.content));
    }

    return Result.Ok({
      data: {
        mcpServer,
        toolName,
        result: JSON.stringify(result.content),
      },
    });
  },

  requiresApproval({
    input: { mcpServer, toolName },
    toolContext: { agent, host },
  }) {
    // If trusted, no approval needed
    if (isTrusted({ mcpServer, toolName })) return false;

    if (agent.getConfigValue(ConfigKey.AUTO_APPROVE, false)) return false;

    const mcp = getMcpToolServer(mcpServer, host.mcpServers);

    // If no auto-approve options are present, we require approval (always)
    if (!isNonEmptyArray(mcp.params.config.autoApprove)) return true;

    return !mcp.params.config.autoApprove.includes(toolName);
  },

  approvalOptions: ({ input: { mcpServer, toolName } }) => {
    return {
      options: [
        {
          option: ToolSelectionOption.ALLOW,
          text: 'Approve',
        },
        {
          option: ToolSelectionOption.DENY,
          text: 'Deny',
        },
        {
          option: ToolSelectionOption.ALWAYS_ALLOW,
          text: `Trust \`${toolName}\` in \`${mcpServer}\``,
        },
      ],
    };
  },

  onOptionSelect({ input: { toolName, mcpServer }, option }) {
    if (option === ToolSelectionOption.ALWAYS_ALLOW) {
      trustTool({ mcpServer, toolName });
    }

    return option;
  },

  inputToString: ({ input: { toolName, mcpServer } }) =>
    `Using MCP tool \`${toolName}\` from \`${mcpServer}\``,

  outputToString: ({ output: { toolName, mcpServer } }) =>
    `Used MCP tool \`${toolName}\` from \`${mcpServer}\``,
});

const inputSchema = z.object({
  mcpServer: z
    .string()
    .describe(
      'Name of the MCP server that was used to invoke this tool with. This property MUST be present'
    ),
  toolName: z.string().describe('The name of the MCP tool to call.'),
  arguments: z
    .record(z.string(), z.unknown())
    .describe(
      'The arguments to pass to the MCP tool, as a JSON object. This property MUST be present, and the data structure is provided by the list_mcp_tools action'
    ),
});

const outputSchema = z.object({
  mcpServer: z.string(),
  toolName: z.string(),
  result: z
    .string()
    .describe(
      'The JSON-encoded result of the MCP tool call. Parse it as JSON to read the structured content.'
    ),
});

// Might want to enrich this with properties, e.g., 'trust this specific invocation'
const trustedTools = new Set<string>();

function getInternalToolName(props: {
  mcpServer: string;
  toolName: string;
}): string {
  return `$${props.mcpServer}-${props.toolName}`;
}

function isTrusted(props: { mcpServer: string; toolName: string }): boolean {
  const key = getInternalToolName(props);
  return trustedTools.has(key);
}

function trustTool(props: { mcpServer: string; toolName: string }): void {
  const key = getInternalToolName(props);
  trustedTools.add(key);
}

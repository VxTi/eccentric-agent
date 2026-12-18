import { RequestError } from '@agentclientprotocol/sdk';
import { type McpCapabilities } from '@agentclientprotocol/sdk/experimental/v2';
import { type SessionMcpServer } from '@eccentric-agent/core';

/** The MCP transports this agent accepts in session lifecycle requests:
 *  stdio only. `session/new` rejects every other transport through
 *  `assertSupportedMcpServers`, keyed off this advertisement. */
export const MCP_CAPABILITIES: McpCapabilities = { stdio: {} };

/** The MCP server declarations the session lifecycle requests carry,
 *  structurally: both protocol versions' `McpServer` unions assign to this —
 *  the stdio variant this agent supports is spelled out, everything else
 *  lands in the open arm and is rejected. v1's stdio shape carries no `type`
 *  discriminator (it is the default transport there); v2 spells it out. */
export type McpServerDeclaration =
  | {
      type?: 'stdio';
      name: string;
      command: string;
      args?: string[] | null;
      env?: McpServerEnvVar[] | null;
    }
  | { type: string; name?: string };

interface McpServerEnvVar {
  name: string;
  value: string;
}

interface StdioMcpServerDeclaration {
  type?: 'stdio';
  name: string;
  command: string;
  args?: string[] | null;
  env?: McpServerEnvVar[] | null;
}

function isStdioServer(
  server: McpServerDeclaration
): server is StdioMcpServerDeclaration {
  return server.type === undefined || server.type === 'stdio';
}

/** Maps the client-supplied `session/new` MCP servers onto core's per-session
 *  server definitions. Only stdio is implemented; every other transport is
 *  rejected instead of silently dropped. */
export function toSessionMcpServers(
  servers: McpServerDeclaration[]
): SessionMcpServer[] {
  return servers.map(server => {
    if (!isStdioServer(server)) {
      // The SDK's unknown-variant arms keep `name` loosely typed here, so it
      // is stringified for the message.
      throw RequestError.invalidParams(
        undefined,
        `MCP server ${JSON.stringify(server.name)} uses the "${server.type}" transport, which this agent does not support; only stdio servers are supported.`
      );
    }

    return {
      name: server.name,
      config: {
        command: server.command,
        args: server.args ?? [],
        env: Object.fromEntries(
          (server.env ?? []).map(({ name, value }) => [name, value])
        ),
      },
    };
  });
}

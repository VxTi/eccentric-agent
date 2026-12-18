import { RequestError, type McpServer } from '@agentclientprotocol/sdk';
import { type SessionMcpServer } from '@eccentric-agent/core';

/** Maps the client-supplied `session/new` MCP servers to core's per-session
 *  server definitions. Only stdio is implemented; every other transport is
 *  rejected instead of silently dropped. */
export function toSessionMcpServers(servers: McpServer[]): SessionMcpServer[] {
  return servers.map(server => {
    // `McpServerStdio` is the only variant without a `type` discriminant.
    if (!('command' in server)) {
      throw RequestError.invalidParams(
        undefined,
        `MCP server "${server.name}" uses the "${server.type}" transport, which this agent does not support; only stdio servers are supported.`
      );
    }

    return {
      name: server.name,
      config: {
        command: server.command,
        args: server.args,
        env: Object.fromEntries(
          server.env.map(({ name, value }) => [name, value])
        ),
      },
    };
  });
}

import { RequestError } from '@agentclientprotocol/sdk';
import { type SessionMcpServer, McpUrlTransport } from '@eccentric-agent/core';

/** The MCP server declarations the session lifecycle requests carry,
 *  structurally: both protocol versions' `McpServer` unions assign to this —
 *  the transports this agent supports are spelled out, everything else lands
 *  in the open arm and is rejected. v1's stdio shape carries no `type`
 *  discriminator (it is the default transport there); v2 spells it out. */
export type McpServerDeclaration =
  | {
      type?: 'stdio';
      name: string;
      command: string;
      args?: string[] | null;
      env?: McpServerEnvVar[] | null;
    }
  | {
      type: 'http' | 'sse';
      name: string;
      url: string;
      headers?: McpServerHeader[] | null;
    }
  | { type: string; name?: string };

interface McpServerEnvVar {
  name: string;
  value: string;
}

interface McpServerHeader {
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

interface UrlMcpServerDeclaration {
  type: 'http' | 'sse';
  name: string;
  url: string;
  headers?: McpServerHeader[] | null;
}

const URL_TRANSPORT: Record<'http' | 'sse', McpUrlTransport> = {
  http: McpUrlTransport.HTTP,
  sse: McpUrlTransport.SSE,
};

function isStdioServer(
  server: McpServerDeclaration
): server is StdioMcpServerDeclaration {
  return server.type === undefined || server.type === 'stdio';
}

function isUrlServer(
  server: McpServerDeclaration
): server is UrlMcpServerDeclaration {
  return server.type === 'http' || server.type === 'sse';
}

function toNameValueRecord<T extends { name: string; value: string }>(
  entries: readonly T[] | null | undefined
): Record<string, string> {
  return Object.fromEntries(
    (entries ?? []).map(({ name, value }) => [name, value])
  );
}

/** Maps the client-supplied `session/new` MCP servers onto core's per-session
 *  server definitions. stdio, http and sse are implemented; every other
 *  transport is rejected instead of silently dropped. */
export function toSessionMcpServers(
  servers: McpServerDeclaration[]
): SessionMcpServer[] {
  return servers.map(server => {
    if (isStdioServer(server)) {
      return {
        name: server.name,
        config: {
          command: server.command,
          args: server.args ?? [],
          env: toNameValueRecord(server.env),
        },
      };
    }

    if (isUrlServer(server)) {
      return {
        name: server.name,
        config: {
          url: server.url,
          transport: URL_TRANSPORT[server.type],
          headers: toNameValueRecord(server.headers),
        },
      };
    }

    // The SDK's unknown-variant arms keep `name` loosely typed here, so it
    // is stringified for the message.
    throw RequestError.invalidParams(
      undefined,
      `MCP server ${JSON.stringify(server.name)} uses the "${server.type}" transport, which this agent does not support; supported transports: stdio, http, sse.`
    );
  });
}

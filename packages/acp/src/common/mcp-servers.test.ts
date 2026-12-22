import { describe, expect, it } from 'vitest';
import { toSessionMcpServers, type McpServerDeclaration } from './mcp-servers';

describe('toSessionMcpServers', () => {
  it('rejects a transport outside the supported set with -32602', () => {
    // No protocol version's `session/new` schema lets a declaration with an
    // unsupported `type` through, so the cast is the only way to reach the
    // open arm here: it guards against schema drift in the SDK.
    const websocketServer: McpServerDeclaration = {
      type: 'websocket',
      name: 'remote',
    };

    expect(() => toSessionMcpServers([websocketServer])).toThrow(
      'MCP server "remote" uses the "websocket" transport, which this agent does not support; supported transports: stdio, http, sse.'
    );
  });
});

import { useEffect, useState, useTransition } from 'react';
import { AgentEvents } from '../../../lib/agent/agent-base';
import {
  failureReason,
  type DisabledMcpConfig,
  type McpInitFailure,
} from '../../../lib/agent/mcp/discovery';
import type { MCP, McpTool } from '../../../lib/agent/mcp/mcp';
import { listMcpTools } from '../../../lib/agent/tools/tool-registry/mcp/mcp-tool-discovery';
import { useAgent } from '../../hooks';

export type McpEntryStatus = 'loaded' | 'failed' | 'disabled';

export interface McpServerEntry {
  name: string;
  status: McpEntryStatus;
  tools: McpTool[];
  failure?: string;
  sourcePath?: string;
}

export interface McpRegistrySnapshot {
  servers: MCP[];
  failures: McpInitFailure[];
  disabled: DisabledMcpConfig[];
}

export async function buildMcpEntries(
  registry: McpRegistrySnapshot,
  listTools: (mcp: MCP) => Promise<McpTool[]>
): Promise<McpServerEntry[]> {
  const servers = await Promise.all(
    registry.servers.map(async (mcp): Promise<McpServerEntry> => {
      try {
        return {
          name: mcp.params.name,
          status: 'loaded',
          tools: await listTools(mcp),
          sourcePath: mcp.params.sourcePath,
        };
      } catch (err) {
        // A server that connected but fails to list its tools is surfaced as
        // failed rather than being dropped from the list.
        return {
          name: mcp.params.name,
          status: 'failed',
          tools: [],
          failure: failureReason(err),
          sourcePath: mcp.params.sourcePath,
        };
      }
    })
  );

  return [
    ...servers,
    ...registry.failures.map(
      ({ name, reason, sourcePath }): McpServerEntry => ({
        name,
        status: 'failed',
        tools: [],
        failure: reason,
        sourcePath,
      })
    ),
    ...registry.disabled.map(
      ({ name, sourcePath }): McpServerEntry => ({
        name,
        status: 'disabled',
        tools: [],
        sourcePath,
      })
    ),
  ];
}

export function useMcpEntries(): {
  entries: McpServerEntry[];
  loading: boolean;
} {
  const { agent } = useAgent();
  const [entries, setEntries] = useState<McpServerEntry[]>([]);
  const [loading, startTransition] = useTransition();
  const [version, setVersion] = useState(0);

  useEffect(() => {
    const bump = (): void => setVersion(v => v + 1);
    agent.on(AgentEvents.MCPS_LOADED, bump);
    return () => {
      agent.off(AgentEvents.MCPS_LOADED, bump);
    };
  }, [agent]);

  useEffect(() => {
    const { servers, failures, disabled } = agent.mcpRegistry;

    setEntries([
      ...servers.map(
        (mcp): McpServerEntry => ({
          name: mcp.params.name,
          status: 'loaded',
          tools: [],
          sourcePath: mcp.params.sourcePath,
        })
      ),
      ...failures.map(
        ({ name, reason, sourcePath }): McpServerEntry => ({
          name,
          status: 'failed',
          tools: [],
          failure: reason,
          sourcePath,
        })
      ),
      ...disabled.map(
        ({ name, sourcePath }): McpServerEntry => ({
          name,
          status: 'disabled',
          tools: [],
          sourcePath,
        })
      ),
    ]);

    let cancelled = false;

    startTransition(() => {
      void buildMcpEntries(agent.mcpRegistry, listMcpTools).then(built => {
        if (cancelled) return;

        setEntries(built);
      });
    });

    return () => {
      cancelled = true;
    };
  }, [agent, version]);

  return { entries, loading };
}

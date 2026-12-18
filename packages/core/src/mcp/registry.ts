import { getErrorMessage } from '@eccentric-agent/utils';
import type { SessionRef } from '../session';
import type { DisabledMcpConfig, McpInitFailure } from './discovery';
import { emitFailedConfigs } from './discovery';
import { loadMcpConfig, MCP } from './mcp';
import type { McpServerCommandConfig } from './models';

/** An MCP server handed to a single agent instance, e.g. by an ACP client in
 *  `session/new`. Never persisted to the user's config files. */
export interface SessionMcpServer {
  name: string;
  config: McpServerCommandConfig;
}

const SESSION_SOURCE = 'session';

export class McpRegistry {
  private readonly _servers = new Set<MCP>();
  private _failures: McpInitFailure[] = [];
  private _disabled: DisabledMcpConfig[] = [];

  public register(server: MCP): void {
    this._servers.add(server);
  }

  public get servers(): MCP[] {
    return Array.from(this._servers);
  }

  public get failures(): McpInitFailure[] {
    return this._failures;
  }

  public get disabled(): DisabledMcpConfig[] {
    return this._disabled;
  }

  /**
   * Clears previously reported failures up front so a failed load leaves an
   * empty failure list (prior servers are kept, matching existing behavior).
   */
  public async load(
    cwd: string,
    signal: AbortSignal,
    session: SessionRef,
    extraServers: SessionMcpServer[] = []
  ): Promise<void> {
    this._failures = [];
    this._disabled = [];
    const { servers, failures, disabled } = await loadMcpConfig(
      cwd,
      signal,
      session
    );
    this._failures = failures;
    this._disabled = disabled;
    servers.forEach(server => this.register(server));

    const extraFailures: McpInitFailure[] = [];
    for (const { name, config } of extraServers) {
      const created = await MCP.create(name, config, SESSION_SOURCE, signal);
      if (created.ok) {
        this.register(created.data);
      } else {
        extraFailures.push({
          name,
          reason: getErrorMessage(created.error),
          sourcePath: SESSION_SOURCE,
        });
      }
    }
    if (extraFailures.length > 0) {
      this._failures.push(...extraFailures);
      emitFailedConfigs(session, extraFailures);
    }
  }

  public async close(): Promise<void> {
    await Promise.allSettled(this.servers.map(server => server.close()));
  }
}

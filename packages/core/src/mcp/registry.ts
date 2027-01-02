import type { SessionEventEmitter } from '../session/session-event-emitter';
import type { DisabledMcpConfig, McpInitFailure } from './discovery';
import type { McpServerConfig } from './models';
import { type FilePath, getErrorMessage } from '@eccentric-agent/utils';
import { loadMcpConfig, MCP } from './mcp';

/** An MCP server handed to a single agent instance, e.g. by an ACP client in
 *  `session/new`. Never persisted to the user's config files. */
export interface SessionMcpServer {
  name: string;
  config: McpServerConfig;
}
const SESSION_SOURCE = 'session' as FilePath; // Doesn't originate from any path - it's provided by the session

export class McpRegistry {
  private readonly _servers = new Set<MCP>();
  private _failures: McpInitFailure[] = [];
  private _disabled: DisabledMcpConfig[] = [];

  /** The failures of the last load; a fresh load clears them up front, so a
   *  failed load leaves an empty list (prior servers are kept, matching the
   *  historical behavior). */
  public get failures(): McpInitFailure[] {
    return this._failures;
  }

  /** The disabled server configs of the last load, as discovery reported
   *  them. */
  public get disabled(): DisabledMcpConfig[] {
    return this._disabled;
  }

  public register(server: MCP): void {
    this._servers.add(server);
  }

  public get servers(): MCP[] {
    return Array.from(this._servers);
  }

  /**
   * Clears previously reported failures up front so a failed load leaves an
   * empty failure list (prior servers are kept, matching existing behavior).
   */
  public async initialize(props: {
    cwd: FilePath;
    signal: AbortSignal;
    eventEmitter: SessionEventEmitter;
    extraServers?: SessionMcpServer[];
  }): Promise<{ failures: McpInitFailure[] }> {
    try {
      const { cwd, signal, extraServers = [] } = props;

      const initFailures: McpInitFailure[] = [];

      const { servers, failures, disabled } = await loadMcpConfig(cwd, signal);
      this._disabled = disabled;
      initFailures.push(...failures);
      servers.forEach(server => this.register(server));

      for (const { name, config } of extraServers) {
        const created = await MCP.create(name, config, SESSION_SOURCE, signal);
        if (created.ok) {
          this.register(created.data);
        } else {
          initFailures.push({
            name,
            reason: getErrorMessage(created.error),
            sourcePath: SESSION_SOURCE,
          });
        }
      }

      this._failures = initFailures;
      return { failures: initFailures };
    } catch (error: unknown) {
      this._failures = [
        {
          name: 'unknown',
          reason: getErrorMessage(error),
          sourcePath: SESSION_SOURCE,
        },
      ];
      return { failures: this._failures };
    }
  }

  public async stop(): Promise<void> {
    await Promise.allSettled(this.servers.map(server => server.close()));
  }
}

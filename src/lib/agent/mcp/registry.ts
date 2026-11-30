import type { DisabledMcpConfig, McpInitFailure } from './discovery';
import { loadMcpConfig, type MCP } from './mcp';

export class McpRegistry {
  private readonly _servers = new Set<MCP>();
  private _failures: McpInitFailure[] = [];
  private _disabled: DisabledMcpConfig[] = [];

  register(server: MCP): void {
    this._servers.add(server);
  }

  get servers(): MCP[] {
    return Array.from(this._servers);
  }

  get failures(): McpInitFailure[] {
    return this._failures;
  }

  get disabled(): DisabledMcpConfig[] {
    return this._disabled;
  }

  /**
   * Clears previously reported failures up front so a failed load leaves an
   * empty failure list (prior servers are kept, matching existing behavior).
   */
  async load(cwd: string, signal: AbortSignal): Promise<void> {
    this._failures = [];
    this._disabled = [];
    const { servers, failures, disabled } = await loadMcpConfig(cwd, signal);
    this._failures = failures;
    this._disabled = disabled;
    servers.forEach(server => this.register(server));
  }
}

import { isNil, isNotNil } from '@vxti/typed';
import {
  getErrorMessage,
  type Optional,
  wrapOptional,
} from '@eccentric-agent/utils';
import {
  discoverLspServers,
  isServerAvailable,
  resolveCommandPath,
} from './discovery';
import { LanguageServer } from './server';
import type { LspServerEntry, LspStatus } from './types';

interface LspState {
  status: LspStatus;
  failure?: string;
}

export class LspRegistry {
  private readonly _servers = new Map<string, LanguageServer>();
  private readonly _states = new Map<string, LspState>();
  private readonly _inFlight = new Map<string, Promise<void>>();
  private _closing = false;

  public constructor(private readonly _onStateChange?: () => void) {}

  public async entries(cwd: string): Promise<LspServerEntry[]> {
    const { servers, failures } = await discoverLspServers(cwd);

    const available: LspServerEntry[] = servers.flatMap(
      ({ name, definition, sourcePath }) => {
        if (isServerAvailable(definition, cwd))
          return [this.toEntry(name, sourcePath)];
        return [
          {
            name,
            status: 'failed',
            failure: `Command "${definition.command}" was not found`,
            sourcePath,
          },
        ];
      }
    );
    const broken: LspServerEntry[] = failures.map(
      ({ name, reason, sourcePath }) => ({
        name,
        status: 'failed',
        failure: reason,
        sourcePath,
      })
    );
    return [...available, ...broken];
  }

  public isRunning(name: string): boolean {
    return this._servers.get(name)?.status === 'active';
  }

  public activeServer(name: string): Optional<LanguageServer> {
    return wrapOptional(() => {
      const server = this._servers.get(name);
      if (isNotNil(server) && server.status === 'active') return server;

      return undefined;
    });
  }

  public isActive(name: string): boolean {
    return this._states.get(name)?.status === 'active';
  }

  public activate(
    name: string,
    cwd: string,
    signal: AbortSignal
  ): Promise<void> {
    if (this.isActive(name)) return Promise.resolve();

    const inFlight = this._inFlight.get(name);
    if (isNotNil(inFlight)) return inFlight;

    const activation = this.startServer(name, cwd, signal);
    this._inFlight.set(name, activation);
    return activation;
  }

  public async activateAll(cwd: string, signal: AbortSignal): Promise<void> {
    const inactiveServers = await this.entries(cwd).then(entries =>
      entries.filter(entry => entry.status === 'inactive')
    );

    await Promise.allSettled(
      inactiveServers.map(({ name }) => this.activate(name, cwd, signal))
    );
  }

  public async close(): Promise<void> {
    this._closing = true;
    const servers = [...this._servers.values()];
    this._servers.clear();
    this._states.clear();

    await Promise.allSettled(servers.map(server => server.close()));
  }

  private async startServer(
    name: string,
    cwd: string,
    signal: AbortSignal
  ): Promise<void> {
    try {
      this._states.set(name, { status: 'starting' });
      this._onStateChange?.();

      const { servers } = await discoverLspServers(cwd);
      const discovered = servers.find(server => server.name === name);
      if (isNil(discovered)) {
        throw new Error(`Language server "${name}" is not available`);
      }

      const commandPath = resolveCommandPath(
        discovered.definition.command,
        cwd
      );
      if (isNil(commandPath)) {
        throw new Error(`Language server "${name}" is not available`);
      }

      const result = await LanguageServer.start(
        name,
        { ...discovered.definition, command: commandPath },
        cwd,
        signal,
        err => this._onServerFailed(name, err)
      );
      if (!result.ok) throw result.error;

      this._servers.set(name, result.data);
      this._states.set(name, { status: 'active' });
      this._onStateChange?.();
    } catch (err) {
      this._states.set(name, {
        status: 'failed',
        failure: getErrorMessage(err),
      });
      throw err instanceof Error ? err : new Error(getErrorMessage(err));
    } finally {
      this._inFlight.delete(name);
    }
  }

  private _onServerFailed(name: string, err: unknown): void {
    if (this._closing) return;
    this._servers.delete(name);
    this._states.set(name, { status: 'failed', failure: getErrorMessage(err) });
    this._onStateChange?.();
  }

  private toEntry(name: string, sourcePath: string): LspServerEntry {
    const state = this._states.get(name);
    const failure = state?.failure;

    return {
      name,
      status: state?.status ?? 'inactive',
      ...(isNil(failure) ? {} : { failure }),
      sourcePath,
    };
  }
}

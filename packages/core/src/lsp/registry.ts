import {
  type AsyncOptional,
  type FilePath,
  type Fn,
  getErrorMessage,
  type Optional,
  wrapOptional,
  wrapOptionalAsync,
} from '@eccentric-agent/utils';
import { isNil, isNotNil } from '@vxti/typed';
import {
  discoverLspServers,
  isServerAvailable,
  resolveCommandPath,
} from './discovery';
import { resolveLspLanguagesForServer } from './languages';
import { LanguageServer } from './server';
import {
  type LspLanguage,
  LspServerStatus,
  type LspServer,
  type StatefulLspServer,
  type LspServerName,
} from './types';

interface LspState {
  status: LspServerStatus;
  failure?: string;
}

export class LspRegistry {
  private readonly _servers = new Map<LspServerName, LanguageServer>();
  private readonly _states = new Map<LspServerName, LspState>();
  private readonly _inFlight = new Map<LspServerName, Promise<void>>();
  private _closing = false;

  public constructor(private readonly _onStateChange?: Fn) {}

  public async listServers(cwd: FilePath): Promise<StatefulLspServer[]> {
    const { servers, failures } = await discoverLspServers(cwd);

    const available = servers
      .values()
      .map((server): StatefulLspServer => {
        if (isServerAvailable(server, cwd)) {
          return this.toStatefulLspServer(server);
        }

        return {
          ...server,
          status: LspServerStatus.FAILED,
          failure: `Command "${server.command}" was not found`,
        };
      })
      .toArray();

    const broken: StatefulLspServer[] = failures.map(
      ({ name, reason, sourcePath }) => ({
        name,
        status: LspServerStatus.FAILED,
        failure: reason,
        sourcePath,
        command: '',
        args: [],
      })
    );
    return [...available, ...broken];
  }

  public isRunning(name: LspServerName): boolean {
    return this._servers.get(name)?.status === LspServerStatus.ACTIVE;
  }

  public activeServer(name: LspServerName): Optional<LanguageServer> {
    return wrapOptional(() => {
      const server = this._servers.get(name);
      if (isNotNil(server) && server.status === LspServerStatus.ACTIVE)
        return server;

      return undefined;
    });
  }

  public isActive(name: LspServerName): boolean {
    return this._states.get(name)?.status === LspServerStatus.ACTIVE;
  }

  public async resolveServerForLanguage(
    language: LspLanguage,
    cwd: FilePath
  ): AsyncOptional<LspServerName> {
    return await wrapOptionalAsync(async () => {
      const { servers } = await discoverLspServers(cwd);
      // Materialized: the iterator is consumed twice (active, then available).
      const candidates = servers
        .values()
        .filter(server =>
          resolveLspLanguagesForServer(server).includes(language)
        )
        .toArray();

      // Reusing an active server avoids a redundant process start; discovery
      // order would otherwise win over activeness.
      const active = candidates.find(({ name }) => this.isActive(name));
      if (isNotNil(active)) return active.name;

      const available = candidates.find(server =>
        isServerAvailable(server, cwd)
      );
      return available?.name;
    });
  }

  public activate(
    name: LspServerName,
    cwd: FilePath,
    signal: AbortSignal
  ): Promise<void> {
    if (this.isActive(name)) return Promise.resolve();

    const inFlight = this._inFlight.get(name);
    if (isNotNil(inFlight)) return inFlight;

    const activation = this.startServer(name, cwd, signal);
    this._inFlight.set(name, activation);
    return activation;
  }

  public async activateAll(cwd: FilePath, signal: AbortSignal): Promise<void> {
    const inactiveServers = await this.listServers(cwd).then(entries =>
      entries.filter(entry => entry.status === LspServerStatus.INACTIVE)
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
    name: LspServerName,
    cwd: FilePath,
    signal: AbortSignal
  ): Promise<void> {
    try {
      this._states.set(name, { status: LspServerStatus.STARTING });
      this._onStateChange?.();

      const { servers } = await discoverLspServers(cwd);
      const discovered = servers.get(name);
      if (isNil(discovered)) {
        throw new Error(`Language server "${name}" is not available`);
      }

      const commandPath = resolveCommandPath(discovered.command, cwd);
      if (isNil(commandPath)) {
        throw new Error(`Language server "${name}" is not available`);
      }

      const result = await LanguageServer.start(
        name,
        { ...discovered, command: commandPath },
        cwd,
        signal,
        err => this.handleServerInitFailure(name, err)
      );
      if (!result.ok) throw result.error;

      this._servers.set(name, result.data);
      this._states.set(name, { status: LspServerStatus.ACTIVE });
      this._onStateChange?.();
    } catch (err) {
      this._states.set(name, {
        status: LspServerStatus.FAILED,
        failure: getErrorMessage(err),
      });
      throw err instanceof Error ? err : new Error(getErrorMessage(err));
    } finally {
      this._inFlight.delete(name);
    }
  }

  private handleServerInitFailure(name: LspServerName, err: unknown): void {
    if (this._closing) return;
    this._servers.delete(name);
    this._states.set(name, {
      status: LspServerStatus.FAILED,
      failure: getErrorMessage(err),
    });
    this._onStateChange?.();
  }

  private toStatefulLspServer(server: LspServer): StatefulLspServer {
    const state = this._states.get(server.name);
    const failure = state?.failure;

    return {
      ...server,
      status: state?.status ?? LspServerStatus.INACTIVE,
      ...(isNil(failure) ? {} : { failure }),
    };
  }
}

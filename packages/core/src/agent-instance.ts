import type { AgentSkill } from './skills/model';
import { isEmptyArray, isNonEmptyArray } from '@vxti/typed';
import { MessageType, SignalEmitter } from '@eccentric-agent/utils';
import { Agent, type AgentProps } from './agent';
import { ConfigKey, HookType } from './agent-base';
import { requestUserInput } from './events';
import { type ILogger, SessionLogger } from './logger';
import { getLanguageFromPath, LspRegistry } from './lsp';
import { McpRegistry, type SessionMcpServer } from './mcp';
import { constructSystemPrompt } from './system-prompt';
import {
  type SessionId,
  createSessionEventEmitter,
  type SessionEventEmitter,
} from './session';
import { Session } from './session';
import { makeToolSet } from './tools/core';
import { toolRegistry, type ToolHostContext } from './tools';

export enum AgentInstanceEvent {
  MCP_SERVERS_LOADED = 'mcp-servers-loaded',
  MCP_LOAD_FAILURE = 'mcp-load-failure',
  LSP_SERVER_STATE_CHANGE = 'lsp-server-state-change',
}

interface EventMap {
  [AgentInstanceEvent.MCP_SERVERS_LOADED]: [];
  [AgentInstanceEvent.MCP_LOAD_FAILURE]: [];
  [AgentInstanceEvent.LSP_SERVER_STATE_CHANGE]: [];
}

export interface Capabilities {
  skills: AgentSkill[];
}

export interface AgentInstanceProps {
  agent: Agent;
  session: Session;
  logger: ILogger;
  /** Extra MCP servers scoped to this instance; never persisted to the
   *  user's config files. */
  mcpServers?: SessionMcpServer[];
}

/** The shell around one conversation's agent: the process-level concerns the
 *  agent itself must not own — the LSP and MCP registries with their child
 *  processes, and the initialization/teardown ordering. Events about this
 *  infrastructure are emitted here, not on the agent. */
export class AgentInstance extends SignalEmitter<EventMap> {
  public readonly agent: Agent;
  public readonly session: Session;
  public readonly logger: ILogger;
  public readonly lspRegistry: LspRegistry;
  public readonly mcpRegistry: McpRegistry;

  private readonly _mcpServers: SessionMcpServer[];
  private _stopPromise?: Promise<void>;

  public constructor({
    agent,
    session,
    logger,
    mcpServers,
  }: AgentInstanceProps) {
    super();
    this.agent = agent;
    this.session = session;
    this.logger = logger;
    this._mcpServers = mcpServers ?? [];
    this.lspRegistry = new LspRegistry(() =>
      this.emit(AgentInstanceEvent.LSP_SERVER_STATE_CHANGE)
    );
    this.mcpRegistry = new McpRegistry();

    // Teardown must not leave MCP or LSP child processes behind, even when a
    // caller only aborts the lifetime signal without awaiting `stop()`.
    session.lifetimeController.signal.addEventListener(
      'abort',
      () => void this.stop(),
      { once: true }
    );
  }

  /** Brings the whole instance up: the agent-level stores (skills, memories)
   *  and this instance's registries, in parallel. */
  public async initialize(): Promise<void> {
    await Promise.all([
      this.agent.loadSkills(),
      this.agent.loadMemories(),
      this.startLspServers(),
      this.loadMcpServers(),
    ]);
  }

  /** Stops the instance's child processes. A stopped flag would let a second
   *  caller return while the first teardown is still in flight (the abort
   *  listener racing an awaited `stop()`), so the in-flight promise is shared:
   *  every caller awaits the same, actual completion. */
  public stop(): Promise<void> {
    this._stopPromise ??= this.teardown();
    return this._stopPromise;
  }

  private async teardown(): Promise<void> {
    await Promise.all([this.lspRegistry.close(), this.mcpRegistry.stop()]);
  }

  public async activateLspServer(name: string): Promise<void> {
    try {
      await this.lspRegistry.activate(
        name,
        this.agent.cwd,
        this.session.lifetimeController.signal
      );
    } finally {
      this.emit(AgentInstanceEvent.LSP_SERVER_STATE_CHANGE);
    }
  }

  public async startLspServers(): Promise<void> {
    try {
      await this.lspRegistry.activateAll(
        this.agent.cwd,
        this.session.lifetimeController.signal
      );
    } finally {
      this.emit(AgentInstanceEvent.LSP_SERVER_STATE_CHANGE);
    }
  }

  public async loadMcpServers(): Promise<boolean> {
    const { failures } = await this.mcpRegistry.initialize({
      cwd: this.agent.cwd,
      signal: this.session.lifetimeController.signal,
      eventEmitter: this.agent.eventEmitter,
      extraServers: this._mcpServers,
    });

    // The user-facing notice discovery used to emit: one generic message
    // listing every server that failed to load, so a broken config is visible
    // in the conversation, not only in the log file.
    if (isNonEmptyArray(failures)) {
      this.agent.eventEmitter.emitMessage({
        type: MessageType.GENERIC,
        failure: true,
        content: `Failed to initialize the following MCPs:\n${failures
          .map(
            ({ name, reason, sourcePath }) =>
              `- ${name}: ${reason} (${sourcePath})`
          )
          .join('\n')}`,
      });
    }

    const succeeded = isEmptyArray(failures);
    this.agent.reportMcpLoadResult(succeeded);
    if (!succeeded) this.emit(AgentInstanceEvent.MCP_LOAD_FAILURE);
    this.emit(AgentInstanceEvent.MCP_SERVERS_LOADED);
    return succeeded;
  }

  public getCapabilities(): Capabilities {
    return { skills: this.agent.skills };
  }
}

export type AgentInstanceFactoryProps = Omit<AgentProps, 'session'> & {
  sessionId?: SessionId;
  lifetimeController: AbortController;
  mcpServers?: SessionMcpServer[];
};
export type AgentInstanceFactory = (
  props: AgentInstanceFactoryProps
) => AgentInstance;

function makeToolHostContext(
  instance: AgentInstance,
  eventEmitter: SessionEventEmitter
): ToolHostContext {
  const { session } = instance;
  return {
    sessionId: session.id,
    lifetimeSignal: session.lifetimeController.signal,
    get mcpServers() {
      return instance.mcpRegistry.servers;
    },
    getActiveLspServer: name => instance.lspRegistry.activeServer(name),
    activateLspServer: name => instance.activateLspServer(name),
    resolveLspServer: filePath =>
      instance.lspRegistry.resolveServerForLanguage(
        getLanguageFromPath(filePath),
        instance.agent.cwd
      ),
    requestInput: (request, options) =>
      requestUserInput({
        ...request,
        sessionId: session.id,
        eventEmitter,
        signal: options.signal,
        timeoutMs: options.timeoutMs,
      }),
  };
}

/** The default factory: session, agent, and instance are built together, and
 *  the agent is wired to the pieces only the instance owns (the MCP registry
 *  fragment of the system prompt, and the toolset). */
export const createAgentInstance: AgentInstanceFactory = props => {
  const session = new Session({
    sessionId: props.sessionId,
    lifetimeController: props.lifetimeController,
  });
  const logger = new SessionLogger(session.id);
  const eventEmitter = createSessionEventEmitter(session.id);
  const agent = new Agent({ ...props, session, logger, eventEmitter });

  const instance = new AgentInstance({
    agent,
    session,
    logger,
    mcpServers: props.mcpServers,
  });

  agent.registerHook(HookType.SYSTEM_PROMPT_INITIALIZATION, () =>
    constructSystemPrompt({
      mcpServers: instance.mcpRegistry.servers,
      cwd: agent.cwd,
      gitIgnore: agent.getConfigValue(ConfigKey.IGNORED_FILES, new Set()),
      skills: agent.skills,
      memories: agent.memory.memories,
    })
  );
  agent.setToolset(
    makeToolSet(
      toolRegistry,
      agent,
      makeToolHostContext(instance, eventEmitter)
    )
  );

  return instance;
};

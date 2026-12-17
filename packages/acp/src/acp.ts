import {
  PROTOCOL_VERSION,
  agent,
  type AgentApp,
  type AgentConnection,
  ClientApp,
  RequestError,
  type ClientSessionCapabilities,
  type ElicitationCapabilities,
  type PlanCapabilities,
  type SessionConfigOptionsCapabilities,
  type Stream,
} from '@agentclientprotocol/sdk';
import { Agent, AgentMetadata, SessionManager } from '@eccentric-agent/core';
import { isNil, isNonEmptyArray, isNotNil } from '@vxti/typed';
import {
  applyConfigOption,
  buildConfigOptions,
  watchConfigOptions,
} from './config-options';
import { PROMPT_CAPABILITIES } from './content-blocks';
import { log, logSession } from './logger';
import { toSessionMcpServers } from './mcp-servers';
import { runPrompt } from './prompt-turn';
import { type AcpAgentFactory } from './types';
import { PACKAGE_VERSION } from './version';

export interface AcpParams {
  agentFactory?: AcpAgentFactory;
}

export class ACP {
  private readonly app: AgentApp;
  private readonly factory: AcpAgentFactory;
  private readonly sessions: SessionManager;
  private connection?: AgentConnection;
  /** The config-option capability the client advertised at `initialize`;
   *  nothing means the client gets no config options and no updates. */
  private configOptionsCapability?: SessionConfigOptionsCapabilities;
  /** The client's `session.*` capabilities advertised at `initialize`;
   *  nothing means GENERIC notices stay plain text and no compaction
   *  updates are sent. */
  private sessionCapabilities?: ClientSessionCapabilities;
  /** The client's elicitation capability advertised at `initialize`;
   *  nothing means non-tool input requests are answered as cancelled. */
  private elicitationCapability?: ElicitationCapabilities;
  /** The client's `plan` capability advertised at `initialize`; nothing means
   *  no plan updates are sent. */
  private planCapability?: PlanCapabilities;

  constructor(params: AcpParams = {}) {
    this.factory = params.agentFactory ?? (props => new Agent(props));
    this.sessions = new SessionManager(this.factory);
    this.app = agent({ name: AgentMetadata.NAME });
    this.registerHandlers();
  }

  connect(target: Stream | ClientApp): AgentConnection {
    // The branches are intentionally identical: `instanceof` narrowing only
    // lets each call match a distinct `AgentApp.connect` overload.
    return target instanceof ClientApp
      ? this.app.connect(target)
      : this.app.connect(target);
  }

  private registerHandlers(): void {
    this.app.onConnect(connection => {
      // An ACP agent is a subprocess of exactly one client: a second
      // connection while the first is still alive is refused outright.
      const previous = this.connection;
      if (isNotNil(previous) && !previous.signal.aborted) {
        log('connection refused: this agent serves a single client connection');
        connection.close(
          new Error('ACP: this agent serves a single client connection')
        );
        return;
      }
      this.connection = connection;
      this.configOptionsCapability = undefined;
      this.sessionCapabilities = undefined;
      this.planCapability = undefined;
      this.elicitationCapability = undefined;
      connection.signal.addEventListener(
        'abort',
        () => {
          this.sessions.teardownAll();
          this.connection = undefined;
          this.configOptionsCapability = undefined;
          this.sessionCapabilities = undefined;
          this.planCapability = undefined;
          this.elicitationCapability = undefined;
        },
        { once: true }
      );
    });

    this.app.onRequest('initialize', ctx => {
      // The client name is operational metadata; never log the full params.
      const clientName = isNil(ctx.params.clientInfo)
        ? undefined
        : ctx.params.clientInfo.name;
      log('initialize', 'client', clientName);
      this.configOptionsCapability =
        ctx.params.clientCapabilities?.session?.configOptions ?? undefined;
      this.sessionCapabilities =
        ctx.params.clientCapabilities?.session ?? undefined;
      this.planCapability = ctx.params.clientCapabilities?.plan ?? undefined;
      this.elicitationCapability =
        ctx.params.clientCapabilities?.elicitation ?? undefined;
      return {
        protocolVersion: PROTOCOL_VERSION,
        agentInfo: {
          name: AgentMetadata.NAME,
          title: AgentMetadata.TITLE,
          version: PACKAGE_VERSION,
        },
        agentCapabilities: { promptCapabilities: PROMPT_CAPABILITIES },
        authMethods: [],
      };
    });

    this.app.onRequest('session/new', async ctx => {
      const mcpServers = toSessionMcpServers(ctx.params.mcpServers);
      const session = this.sessions.create({ cwd: ctx.params.cwd, mcpServers });
      logSession(
        session.sessionId,
        'session/new',
        'cwd',
        ctx.params.cwd,
        'sessionId',
        session.sessionId,
        'mcpServers',
        mcpServers.length
      );
      // The servers are started before the response so the tools they expose
      // are already available to the first turn of the session. A failed
      // startup is reported to core's status flags but must not fail the
      // session, so it is only logged here.
      if (isNonEmptyArray(mcpServers)) {
        const loaded = await session.agent.loadMcpServers();
        if (!loaded) {
          logSession(
            session.sessionId,
            'session/new',
            'one or more mcp servers failed to start'
          );
        }
      }
      const capability = this.configOptionsCapability;
      if (isNil(capability)) return { sessionId: session.sessionId };

      const supportsBoolean = isNotNil(capability.boolean);
      const detach = watchConfigOptions(
        session.agent,
        supportsBoolean,
        options =>
          ctx.client.notify('session/update', {
            sessionId: session.sessionId,
            update: {
              sessionUpdate: 'config_option_update',
              configOptions: options,
            },
          })
      );
      // The watcher lives as long as the session: it is detached on teardown
      // alongside the agent it listens to.
      session.lifetimeController.signal.addEventListener('abort', detach, {
        once: true,
      });
      return {
        sessionId: session.sessionId,
        configOptions: buildConfigOptions(session.agent, supportsBoolean),
      };
    });

    this.app.onRequest('session/set_config_option', ctx => {
      const lookup = this.sessions.get(ctx.params.sessionId);
      if (!lookup.hasValue()) {
        throw RequestError.sessionNotFound(ctx.params.sessionId);
      }
      const capability = this.configOptionsCapability;
      if (isNil(capability)) {
        throw RequestError.invalidParams(
          undefined,
          'The client did not advertise config option support.'
        );
      }
      const session = lookup.value();
      const supportsBoolean = isNotNil(capability.boolean);
      const agent = session.agent;
      applyConfigOption(
        agent,
        ctx.params.configId,
        ctx.params.value,
        supportsBoolean
      );
      logSession(
        session.sessionId,
        'session/set_config_option',
        'sessionId',
        session.sessionId,
        'configId',
        ctx.params.configId
      );
      return { configOptions: buildConfigOptions(agent, supportsBoolean) };
    });

    this.app.onRequest('session/prompt', ctx =>
      runPrompt(this.sessions, ctx, {
        sessionCapabilities: this.sessionCapabilities,
        planCapability: this.planCapability,
        elicitationCapability: this.elicitationCapability,
      })
    );

    this.app.onNotification('session/cancel', ctx => {
      const lookup = this.sessions.get(ctx.params.sessionId);
      if (!lookup.hasValue()) return;
      const session = lookup.value();
      logSession(
        session.sessionId,
        'session/cancel',
        'sessionId',
        session.sessionId
      );
      // Every live turn is interrupted, queued ones included; a prompt sent
      // after the cancel ran is untouched and starts a fresh turn.
      session.interruptTurns();
    });
  }
}

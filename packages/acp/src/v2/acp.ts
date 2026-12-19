import {
  PROTOCOL_VERSION,
  agent,
  type AgentApp,
  type AgentConnectOptions,
  type AgentConnection,
  assertSupportedMcpServers,
  ClientApp,
  RequestError,
  type McpCapabilities,
  type PromptCapabilities,
  type Stream,
} from '@agentclientprotocol/sdk/experimental/v2';
import { AgentMetadata } from '@eccentric-agent/core';
import { AgentEngine } from '../common/agent-engine';
import { applyConfigOption } from '../common/config-options';
import { log, logSession } from '../logger';
import { toSessionMcpServers } from '../common/mcp-servers';
import {
  listSessions,
  rejectChildSession,
  setupSession,
  type LifecycleOptions,
} from '../common/lifecycle';
import { type AcpAgentFactory } from '../common/types';
import { PACKAGE_VERSION } from '../version';
import { buildConfigOptions, toV2ConfigOptions } from './config-options';
import { notifyAvailableCommands, toAvailableCommands } from './commands';
import { closeSession, resumeSession } from './lifecycle';
import { runPrompt } from './prompt-turn';

/** The prompt capabilities advertised at `initialize` (v2): text and
 *  `resource_link` blocks are the baseline, nothing else is advertised, so
 *  nothing else is accepted by `session/prompt`. */
const PROMPT_CAPABILITIES: PromptCapabilities = {};

/** The MCP transports this agent accepts in session lifecycle requests:
 *  stdio only. `session/new` rejects every other transport through
 *  `assertSupportedMcpServers`, keyed off this advertisement. */
const MCP_CAPABILITIES: McpCapabilities = { stdio: {} };

export interface AcpParams {
  agentFactory?: AcpAgentFactory;
  /** An engine to serve on instead of a private one: the dual-stack router
   *  builds the version adapters over one engine, so its registries and
   *  connection state stay shared. */
  engine?: AgentEngine;
}

/** The v2 app: the thin adapter that registers the v2 handlers over the
 *  version-neutral engine and serves the engine's turns through the v2
 *  update sink. */
export class AcpV2 {
  private readonly app: AgentApp;
  private readonly engine: AgentEngine;

  constructor(params: AcpParams = {}) {
    this.engine = params.engine ?? new AgentEngine(params);
    this.app = agent({ name: AgentMetadata.NAME });
    this.registerHandlers();
  }

  connect(
    target: Stream | ClientApp,
    options?: AgentConnectOptions
  ): AgentConnection {
    // The branches are intentionally identical: `instanceof` narrowing only
    // lets each call match a distinct `AgentApp.connect` overload.
    return target instanceof ClientApp
      ? this.app.connect(target)
      : // The SDK's public `connect` overloads omit `options`, but the runtime
        // accepts `deferConnectHandlers`; the router needs it forwarded so its
        // `startConnectHandlers()` runs the connect handlers exactly once.
        (
          this.app.connect as (
            stream: Stream,
            options?: AgentConnectOptions
          ) => AgentConnection
        )(target, options);
  }

  /** Closes the live connection, ending `serve()` on its `closed` promise.
   *  A no-op when no connection is live. */
  shutdown(): void {
    this.engine.shutdown();
  }

  private registerHandlers(): void {
    this.app.onConnect(connection =>
      this.engine.attachConnection(connection, this)
    );

    this.app.onRequest('initialize', ctx => {
      // The client name is operational metadata; never log the full params.
      const clientName = ctx.params.info.name;
      const elicitationCapability =
        ctx.params.capabilities?.elicitation ?? undefined;
      log(
        'initialize',
        'client',
        clientName,
        'protocolVersion',
        PROTOCOL_VERSION,
        'elicitationCapability',
        elicitationCapability
      );
      this.engine.captureElicitationCapability(elicitationCapability);
      return {
        protocolVersion: PROTOCOL_VERSION,
        info: {
          name: AgentMetadata.NAME,
          title: AgentMetadata.TITLE,
          version: PACKAGE_VERSION,
        },
        capabilities: {
          session: {
            prompt: PROMPT_CAPABILITIES,
            mcp: MCP_CAPABILITIES,
          },
        },
        authMethods: [],
      };
    });

    this.app.onRequest('session/new', async ctx => {
      const mcpServers = ctx.params.mcpServers ?? [];
      // Duplicate names, unadvertised transports (v1's `sse` included) and
      // relative stdio commands are rejected before any session is created.
      assertSupportedMcpServers(mcpServers, MCP_CAPABILITIES);
      const session = this.engine.sessions.create({
        cwd: ctx.params.cwd,
        mcpServers: toSessionMcpServers(mcpServers),
      });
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
      await setupSession(session, mcpServers.length, {
        notifyCommands: () =>
          notifyAvailableCommands(ctx.client, session.agent, session.sessionId),
        // Config options are baseline in v2: always advertised and always
        // watched for changes.
        notifyConfigOptions: options =>
          ctx.client.notify('session/update', {
            sessionId: session.sessionId,
            update: {
              sessionUpdate: 'config_option_update',
              configOptions: toV2ConfigOptions(options),
            },
          }),
      });
      // The first command list rides the response itself: v2 lets the
      // `session/new` response carry `availableCommands`, which replaces any
      // list from earlier updates, so no deferral past the response is needed.
      return {
        sessionId: session.sessionId,
        configOptions: buildConfigOptions(session.agent),
        availableCommands: toAvailableCommands(session.agent),
      };
    });

    this.app.onRequest('session/set_config_option', ctx => {
      rejectChildSession(
        this.engine.childSessions,
        ctx.params.sessionId,
        'session/set_config_option'
      );
      const lookup = this.engine.sessions.get(ctx.params.sessionId);
      if (!lookup.hasValue()) {
        throw RequestError.sessionNotFound(ctx.params.sessionId);
      }
      const session = lookup.value();
      const agent = session.agent;
      applyConfigOption(agent, ctx.params);
      logSession(
        session.sessionId,
        'session/set_config_option',
        'sessionId',
        session.sessionId,
        'configId',
        ctx.params.configId
      );
      return { configOptions: buildConfigOptions(agent) };
    });

    this.app.onRequest('session/prompt', ctx => {
      rejectChildSession(
        this.engine.childSessions,
        ctx.params.sessionId,
        'session/prompt'
      );
      const lookup = this.engine.sessions.get(ctx.params.sessionId);
      if (!lookup.hasValue()) {
        throw RequestError.sessionNotFound(ctx.params.sessionId);
      }
      const session = lookup.value();
      return runPrompt(
        session,
        this.engine.ensurePromptRegistry(session),
        ctx,
        {
          elicitationCapability: this.engine.elicitationCapability,
          childSessions: this.engine.childSessions,
        }
      );
    });

    this.app.onNotification('session/cancel', ctx => {
      if (this.engine.childSessions.isChildSession(ctx.params.sessionId)) {
        // Children advertise no `capabilities.cancel`, so v2 says ignore the
        // cancel rather than disturb the parent's work.
        logSession(
          ctx.params.sessionId,
          'session/cancel ignored for a child session'
        );
        return;
      }
      const lookup = this.engine.sessions.get(ctx.params.sessionId);
      if (!lookup.hasValue()) return;
      const session = lookup.value();
      logSession(
        session.sessionId,
        'session/cancel',
        'sessionId',
        session.sessionId
      );
      // Prompts received before the cancel but not yet inserted are answered
      // with `-32800` — the v2 `session/prompt` contract. A prompt arriving
      // after the cancel is not rejected: it is held until the cancelled work
      // has reported idle, which `Session.enqueueTurn` already guarantees by
      // serializing turns.
      this.engine.prompts.get(session.sessionId)?.dropAllHeld();
      // Every live turn is interrupted, queued ones included; a prompt sent
      // after the cancel ran is untouched and starts a fresh turn.
      session.interruptTurns();
    });

    this.app.onRequest('session/list', ctx =>
      listSessions(this.lifecycleOptions(), ctx.params)
    );

    this.app.onRequest('session/resume', ctx =>
      resumeSession(this.lifecycleOptions(), ctx)
    );

    this.app.onRequest('session/close', ctx =>
      closeSession(this.lifecycleOptions(), ctx)
    );
  }

  /** The shared state of the baseline lifecycle handlers: they act on the
   *  same session registry, prompt registries and child-session registry as
   *  the other handlers. */
  private lifecycleOptions(): LifecycleOptions {
    return {
      sessions: this.engine.sessions,
      prompts: this.engine.prompts,
      childSessions: this.engine.childSessions,
    };
  }
}

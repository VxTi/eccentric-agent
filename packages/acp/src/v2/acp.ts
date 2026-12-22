import { type AgentFactory, AgentMetadata } from '@eccentric-agent/core';
import { v2 } from '../acp';
import { AcpClient } from '../common/acp-client';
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
import { PACKAGE_VERSION } from '../version';
import { buildConfigOptions, toV2ConfigOptions } from './config-options';
import { notifyAvailableCommands, toAvailableCommands } from './commands';
import { closeSession, resumeSession } from './lifecycle';
import { runPrompt } from './prompt-turn';

const PROMPT_CAPABILITIES: v2.PromptCapabilities = { image: {} };
const MCP_CAPABILITIES: v2.McpCapabilities = { stdio: {}, http: {} };

export interface AcpV2ClientParams {
  engine?: AgentEngine;
  agentFactory?: AgentFactory;
}

export class AcpV2 extends AcpClient {
  private readonly app: v2.AgentApp;
  private readonly engine: AgentEngine;

  public constructor({ engine, agentFactory }: AcpV2ClientParams = {}) {
    super();
    this.engine = engine ?? new AgentEngine({ agentFactory });
    this.app = v2.agent({ name: AgentMetadata.NAME });
    this.registerHandlers();
  }

  public connect(
    target: v2.Stream | v2.ClientApp,
    options?: v2.AgentConnectOptions
  ): v2.AgentConnection {
    type StreamConnectFn = (
      stream: v2.Stream,
      options?: v2.AgentConnectOptions
    ) => v2.AgentConnection;

    // The branches are intentionally identical: `instanceof` narrowing only
    // lets each call match a distinct `AgentApp.connect` overload.
    return target instanceof v2.ClientApp
      ? this.app.connect(target)
      : // The SDK's public `connect` overloads omit `options`, but the runtime
        // accepts `deferConnectHandlers`; the router needs it forwarded so its
        // `startConnectHandlers()` runs the connect handlers exactly once.
        (this.app.connect as StreamConnectFn)(target, options);
  }

  protected initialize(
    ctx: v2.AgentRequestContext<v2.InitializeRequest>
  ): v2.InitializeResponse {
    // The client name is operational metadata; never log the full params.
    const clientName = ctx.params.info.name;
    const elicitationCapability =
      ctx.params.capabilities?.elicitation ?? undefined;
    log(
      'initialize',
      'client',
      clientName,
      'protocolVersion',
      v2.PROTOCOL_VERSION,
      'elicitationCapability',
      elicitationCapability
    );
    this.engine.captureElicitationCapability(elicitationCapability);
    return {
      protocolVersion: v2.PROTOCOL_VERSION,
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
  }

  protected async createSession(
    ctx: v2.AgentRequestContext<v2.NewSessionRequest>
  ): Promise<v2.NewSessionResponse> {
    const mcpServers = ctx.params.mcpServers ?? [];
    // Duplicate names, unadvertised transports (v1's `sse` included) and
    // relative stdio commands are rejected before any session is created.
    v2.assertSupportedMcpServers(mcpServers, MCP_CAPABILITIES);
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
      notifySessionInfo: title =>
        ctx.client.notify('session/update', {
          sessionId: session.sessionId,
          update: { sessionUpdate: 'session_info_update', title },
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
  }

  private setConfigOption(
    ctx: v2.AgentRequestContext<v2.SetSessionConfigOptionRequest>
  ): v2.SetSessionConfigOptionResponse {
    rejectChildSession(
      this.engine.childSessions,
      ctx.params.sessionId,
      'session/set_config_option'
    );
    const lookup = this.engine.sessions.get(ctx.params.sessionId);
    if (!lookup.hasValue()) {
      throw v2.RequestError.sessionNotFound(ctx.params.sessionId);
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
  }

  protected prompt(
    ctx: v2.AgentRequestContext<v2.PromptRequest>
  ): Promise<v2.PromptResponse> {
    rejectChildSession(
      this.engine.childSessions,
      ctx.params.sessionId,
      'session/prompt'
    );
    const lookup = this.engine.sessions.get(ctx.params.sessionId);
    if (!lookup.hasValue()) {
      throw v2.RequestError.sessionNotFound(ctx.params.sessionId);
    }
    const session = lookup.value();
    return runPrompt(session, this.engine.ensurePromptRegistry(session), ctx, {
      elicitationCapability: this.engine.elicitationCapability,
      childSessions: this.engine.childSessions,
    });
  }

  protected cancel(
    ctx: v2.AgentNotificationContext<v2.CancelSessionNotification>
  ): void {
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
    this.engine.prompts.get(session.sessionId)?.dropAllPendingAcknowledgments();
    // Every live turn is interrupted, queued ones included; a prompt sent
    // after the cancel ran is untouched and starts a fresh turn.
    session.interruptTurns();
  }

  /** Closes the live connection, ending `serve()` on its `closed` promise.
   *  A no-op when no connection is live. */
  public close(): void {
    this.engine.close();
  }

  protected registerHandlers(): void {
    this.app.onConnect(connection =>
      this.engine.attachConnection(connection, this)
    );

    this.app.onRequest('initialize', ctx => this.initialize(ctx));

    this.app.onRequest('session/new', async ctx => this.createSession(ctx));

    this.app.onRequest('session/set_config_option', ctx =>
      this.setConfigOption(ctx)
    );

    this.app.onRequest('session/prompt', ctx => this.prompt(ctx));

    this.app.onNotification('session/cancel', ctx => this.cancel(ctx));

    this.app.onRequest('session/list', ctx =>
      listSessions(this.getLifecycleOptions(), ctx.params)
    );

    this.app.onRequest('session/resume', ctx =>
      resumeSession(this.getLifecycleOptions(), ctx)
    );

    this.app.onRequest('session/close', ctx =>
      closeSession(this.getLifecycleOptions(), ctx)
    );
  }

  /** The shared state of the baseline lifecycle handlers: they act on the
   *  same session registry, prompt registries and child-session registry as
   *  the other handlers. */
  private getLifecycleOptions(): LifecycleOptions {
    return {
      sessions: this.engine.sessions,
      prompts: this.engine.prompts,
      childSessions: this.engine.childSessions,
    };
  }
}

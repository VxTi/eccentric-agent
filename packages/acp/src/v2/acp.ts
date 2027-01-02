import type { FilePath } from '@eccentric-agent/utils';
import type { IAcpClient } from '../common/acp-client';
import {
  type AgentInstanceFactory,
  AgentMetadata,
  GlobalLogger,
  type SessionId,
} from '@eccentric-agent/core';
import { isNotNil } from '@vxti/typed';
import { v2 } from '../acp';
import { AgentEngine } from '../common/agent-engine';
import { applyConfigOption } from '../common/config-options';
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
import { runPrompt } from './prompt-turn';
import { V2UpdateSink } from './updates';

const PROMPT_CAPABILITIES: v2.PromptCapabilities = { image: {} };
const MCP_CAPABILITIES: v2.McpCapabilities = { stdio: {}, http: {} };

export interface AcpV2ClientParams {
  engine?: AgentEngine;
  agentFactory?: AgentInstanceFactory;
}

export class AcpV2 implements IAcpClient {
  private readonly app: v2.AgentApp;
  private readonly engine: AgentEngine;

  public constructor({ engine, agentFactory }: AcpV2ClientParams = {}) {
    this.engine =
      engine ?? new AgentEngine({ agentInstanceFactory: agentFactory });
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
    GlobalLogger.log('initialize', {
      client: clientName,
      protocolVersion: v2.PROTOCOL_VERSION,
      elicitationCapability,
    });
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
    const { mcpServers = [] } = ctx.params;
    const cwd = ctx.params.cwd as FilePath;
    // Duplicate names, unadvertised transports (v1's `sse` included) and
    // relative stdio commands are rejected before any session is created.
    v2.assertSupportedMcpServers(mcpServers, MCP_CAPABILITIES);
    const instance = this.engine.sessionManager.create({
      cwd,
      mcpServers: toSessionMcpServers(mcpServers),
    });
    const { agent, session, logger } = instance;
    const sessionId = session.id;
    logger.log('session/new', {
      cwd,
      sessionId,
      mcpServers: mcpServers.length,
    });
    await setupSession(instance, {
      notifyCommands: () =>
        notifyAvailableCommands(
          ctx.client,
          instance.getCapabilities(),
          sessionId
        ),
      // Config options are baseline in v2: always advertised and always
      // watched for changes.
      notifyConfigOptions: options =>
        ctx.client.notify('session/update', {
          sessionId,
          update: {
            sessionUpdate: 'config_option_update',
            configOptions: toV2ConfigOptions(options),
          },
        }),
      notifySessionInfo: title =>
        ctx.client.notify('session/update', {
          sessionId,
          update: { sessionUpdate: 'session_info_update', title },
        }),
    });
    // The first command list rides the response itself: v2 lets the
    // `session/new` response carry `availableCommands`, which replaces any
    // list from earlier updates, so no deferral past the response is needed.
    return {
      sessionId,
      configOptions: buildConfigOptions(agent),
      availableCommands: toAvailableCommands(instance.getCapabilities()),
    };
  }

  private setConfigOption(
    ctx: v2.AgentRequestContext<v2.SetSessionConfigOptionRequest>
  ): v2.SetSessionConfigOptionResponse {
    const sessionId = ctx.params.sessionId as SessionId;
    rejectChildSession(
      this.engine.childSessions,
      sessionId,
      'session/set_config_option'
    );
    const instanceLookup = this.engine.sessionManager.get(sessionId);
    if (!instanceLookup.hasValue()) {
      throw v2.RequestError.sessionNotFound(sessionId);
    }
    const instance = instanceLookup.value();
    const { agent, logger } = instance;

    applyConfigOption(agent, ctx.params);
    logger.log('session/set_config_option', { configId: ctx.params.configId });
    return { configOptions: buildConfigOptions(agent) };
  }

  protected prompt(
    ctx: v2.AgentRequestContext<v2.PromptRequest>
  ): Promise<v2.PromptResponse> {
    const sessionId = ctx.params.sessionId as SessionId;
    rejectChildSession(this.engine.childSessions, sessionId, 'session/prompt');
    const lookup = this.engine.sessionManager.get(sessionId);
    if (!lookup.hasValue()) {
      throw v2.RequestError.sessionNotFound(sessionId);
    }
    const instance = lookup.value();
    return runPrompt(
      instance,
      this.engine.ensurePromptRegistry(instance.session),
      ctx,
      {
        elicitationCapability: this.engine.elicitationCapability,
        childSessions: this.engine.childSessions,
      }
    );
  }

  protected cancel(
    ctx: v2.AgentNotificationContext<v2.CancelSessionNotification>
  ): void {
    const sessionId = ctx.params.sessionId as SessionId;
    if (this.engine.childSessions.isChildSession(sessionId)) {
      return;
    }

    const lookup = this.engine.sessionManager.get(sessionId);
    if (!lookup.hasValue()) return;
    const { logger, session } = lookup.value();
    logger.log('session/cancel', { sessionId: session.id });
    // Prompts received before the cancel but not yet inserted are answered
    // with `-32800` — the v2 `session/prompt` contract. A prompt arriving
    // after the cancel is not rejected: it is held until the cancelled work
    // has reported idle, which `Session.enqueueTurn` already guarantees by
    // serializing turns.
    this.engine.prompts.get(session.id)?.dropAllPendingAcknowledgments();
    session.interruptTurns();
  }

  /** Closes the live connection, ending `serve()` on its `closed` promise.
   *  A no-op when no connection is live. */
  public close(): void {
    this.engine.close();
  }

  protected registerHandlers(): void {
    // `onConnect` discards the handler's promise: an attach failure would go
    // unhandled (v1 awaits it), so it is surfaced through the global log.
    this.app.onConnect(connection =>
      this.engine
        .attachConnection(connection, this)
        .catch(error =>
          GlobalLogger.log('failed to attach connection', { error })
        )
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
    this.app.onRequest('session/resume', ctx => this.resumeSession(ctx));
    this.app.onRequest('session/close', ctx => this.closeSession(ctx));
  }

  /** The shared state of the baseline lifecycle handlers: they act on the
   *  same session registry, prompt registries and child-session registry as
   *  the other handlers. */
  private getLifecycleOptions(): LifecycleOptions {
    return {
      sessionManager: this.engine.sessionManager,
      prompts: this.engine.prompts,
      childSessions: this.engine.childSessions,
    };
  }

  protected async resumeSession(
    ctx: v2.AgentRequestContext<v2.ResumeSessionRequest>
  ): Promise<v2.ResumeSessionResponse> {
    const sessionId = ctx.params.sessionId as SessionId;
    const options = this.getLifecycleOptions();
    rejectChildSession(options.childSessions, sessionId, 'session/resume');
    const sessionLookup = options.sessionManager.get(sessionId);

    if (!sessionLookup.hasValue()) {
      // Policy: an id this process does not hold is unknown. Nothing is
      // persisted — no transcript, no config snapshot — so a session cannot be
      // reconstructed after its connection (or the process) ended, and the
      // `-32002` with the structured `sessionId` data says so, the same code
      // the other session handlers use for unknown ids.
      throw v2.RequestError.sessionNotFound(sessionId);
    }

    const instance = sessionLookup.value();
    const { agent, session, logger } = instance;
    const replayFrom = ctx.params.replayFrom;
    if (isNotNil(replayFrom) && replayFrom.type !== 'start') {
      // Unsupported cursors are rejected without replaying anything (v2
      // `session/resume`); `{ type: 'start' }` is the only cursor this agent
      // could ever honor.
      throw v2.RequestError.invalidParams(
        replayFrom,
        `Unsupported replay cursor type \`${replayFrom.type}\`.`
      );
    }
    if (isNotNil(replayFrom)) {
      // Replay of conversation history is unsupported: no transcript is
      // persisted, so there is no history to replay and no `replay_complete` is
      // sent. The successful response still closes the replay window — a replay
      // is truncated only when it ends without `replay_complete` AND without a
      // successful response — but a client that needs the history must create a
      // new session. Announced child sessions are held as ids only, so the
      // resume mirrors nothing for them: live children keep streaming through
      // their delegating turn, settled ones are gone.
      logger.log('session/resume replay unsupported');
    } else {
      // The resumed session keeps what it was created with: the request's
      // `mcpServers`/`additionalDirectories` are not re-applied to a live agent,
      // and `systemPrompt` is not advertised (clients MUST NOT send it).
      logger.log('session/resume');
    }
    // The snapshot reports the foreground state the client resumes into: a
    // pending turn keeps streaming its own updates and its final idle, so the
    // snapshot only distinguishes running from idle.
    await new V2UpdateSink(ctx.client).notifyState(
      session.id,
      session.hasPendingTurns ? { state: 'running' } : { state: 'idle' }
    );
    return {
      configOptions: buildConfigOptions(agent),
      availableCommands: toAvailableCommands(instance.getCapabilities()),
    };
  }

  protected async closeSession(
    ctx: v2.AgentRequestContext<v2.CloseSessionRequest>
  ): Promise<void> {
    const { childSessions, prompts, sessionManager } =
      this.getLifecycleOptions();
    const sessionId = ctx.params.sessionId as SessionId;

    rejectChildSession(childSessions, sessionId, 'session/close');
    const lookup = sessionManager.get(sessionId);
    // Closing a session that does not exist or is not active succeeds (v2
    // `session/close`; clients treat `-32002` as a successful close).
    if (!lookup.hasValue()) return;
    const { session, logger } = lookup.value();

    logger.log('session/close');
    // Prompts received but never inserted are answered with `-32800`, exactly
    // as `session/cancel` answers them; inserted prompts keep resolving with
    // their message id.
    prompts.get(sessionId)?.dropAllPendingAcknowledgments();
    session.interruptTurns();
    // The interrupted work's idle snapshots must precede the close response:
    // this no-op turn joins the live chain behind them.
    await session.enqueueTurn(() => Promise.resolve());
    childSessions.removeParent(sessionId);
    await sessionManager.terminateSession(sessionId);
  }
}

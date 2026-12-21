import { v1 } from '../acp';
import {
  type AgentFactory,
  AgentMetadata,
  type Session,
} from '@eccentric-agent/core';
import { isNotNil } from '@vxti/typed';
import { AcpClient } from '../common/acp-client';
import { AgentEngine } from '../common/agent-engine';
import { applyConfigOption, toConfigOptions } from '../common/config-options';
import { toAgentCommands } from '../common/commands';
import {
  joinContentBlockText,
  type PromptContent,
} from '../common/content-blocks';
import {
  listSessions,
  rejectChildSession,
  setupSession,
} from '../common/lifecycle';
import { log, logSession } from '../logger';
import { toSessionMcpServers } from '../common/mcp-servers';
import { TurnRunner, type TurnOutcome } from '../common/turn-runner';
import {
  hasSubagentCapability,
  toNeutralConfigOptionRequest,
  toV1ConfigOptions,
  toV1PermissionPayload,
  V1UpdateSink,
} from './update-mapper';
import { AcpStopReason } from '../common/types';
import { PACKAGE_VERSION } from '../version';

const PROMPT_CAPABILITIES: v1.PromptCapabilities = { image: true };
const MCP_CAPABILITIES: v1.McpCapabilities = { http: true, sse: true };

export interface AcpV1ClientParams {
  engine?: AgentEngine;
  agentFactory?: AgentFactory;
}

export class AcpV1 extends AcpClient {
  private readonly app: v1.AgentApp;
  private readonly engine: AgentEngine;
  private capabilities?: v1.ClientCapabilities;

  constructor({ engine, agentFactory }: AcpV1ClientParams = {}) {
    super();
    this.engine = engine ?? new AgentEngine({ agentFactory });
    this.app = v1.agent({ name: AgentMetadata.NAME });
    this.registerHandlers();
  }

  public connect(
    target: v1.Stream | v1.ClientApp,
    options?: v1.AgentConnectOptions
  ): v1.AgentConnection {
    type StreamConnectFn = (
      stream: v1.Stream,
      options?: v1.AgentConnectOptions
    ) => v1.AgentConnection;

    // The branches are intentionally identical: `instanceof` narrowing only
    // lets each call match a distinct `AgentApp.connect` overload.
    return target instanceof v1.ClientApp
      ? this.app.connect(target)
      : // The SDK's public `connect` overloads omit `options`, but the runtime
        // accepts `deferConnectHandlers`; the router needs it forwarded so its
        // `startConnectHandlers()` runs the connect handlers exactly once.
        (this.app.connect as StreamConnectFn)(target, options);
  }

  protected initialize(
    ctx: v1.AgentRequestContext<v1.InitializeRequest>
  ): v1.InitializeResponse {
    // The router fabricates v1 capabilities when a client downgrades from
    // v2 (fs/terminal false, `configOptions.boolean: {}`, `plan: {}`), so
    // the raw declaration is logged for live debugging instead of being
    // taken at face value beyond the normal gating.
    const { clientInfo, protocolVersion, clientCapabilities } = ctx.params;
    log(
      'initialize',
      'client',
      clientInfo,
      'protocolVersion',
      protocolVersion,
      'clientCapabilities',
      clientCapabilities
    );
    this.capabilities = clientCapabilities;
    this.engine.captureElicitationCapability(
      clientCapabilities?.elicitation ?? undefined
    );
    return {
      protocolVersion: v1.PROTOCOL_VERSION,
      agentCapabilities: {
        promptCapabilities: PROMPT_CAPABILITIES,
        mcpCapabilities: MCP_CAPABILITIES,
      },
      agentInfo: {
        name: AgentMetadata.NAME,
        title: AgentMetadata.TITLE,
        version: PACKAGE_VERSION,
      },
      authMethods: [],
    };
  }

  /** Closes the live connection, ending `serve()` on its `closed` promise.
   *  A no-op when no connection is live. */
  public close(): void {
    this.engine.close();
  }

  protected registerHandlers(): void {
    this.app.onConnect(connection => {
      this.engine.attachConnection(connection, this);
      connection.signal.addEventListener(
        'abort',
        () => {
          this.capabilities = undefined;
        },
        { once: true }
      );
    });

    this.app.onRequest('initialize', ctx => this.initialize(ctx));

    this.app.onRequest('session/new', ctx => this.createSession(ctx));

    this.app.onRequest('session/set_config_option', ctx =>
      this.setConfigOption(ctx)
    );

    this.app.onRequest('session/prompt', ctx => this.prompt(ctx));

    this.app.onNotification('session/cancel', ctx => this.cancel(ctx));

    this.app.onRequest('session/list', ctx =>
      listSessions({ sessions: this.engine.sessions }, ctx.params)
    );
  }

  protected async createSession(
    ctx: v1.AgentRequestContext<v1.NewSessionRequest>
  ): Promise<v1.NewSessionResponse> {
    const session = this.engine.sessions.create({
      cwd: ctx.params.cwd,
      mcpServers: toSessionMcpServers(ctx.params.mcpServers),
    });
    logSession(
      session.sessionId,
      'session/new',
      'cwd',
      ctx.params.cwd,
      'sessionId',
      session.sessionId,
      'mcpServers',
      ctx.params.mcpServers.length
    );
    // The command notification is the version seam: v1's `session/new`
    // response has no `availableCommands` field, so the first list rides a
    // `session/update` notification instead.
    const notifyCommands = async (): Promise<void> => {
      await ctx.client.notify('session/update', {
        sessionId: session.sessionId,
        update: {
          sessionUpdate: 'available_commands_update',
          // v1's `AvailableCommand` has no `type` discriminator.
          availableCommands: toAgentCommands(session.agent),
        },
      });
    };
    await setupSession(session, ctx.params.mcpServers.length, {
      notifyCommands,
      notifyConfigOptions: hasConfigOptions(this.capabilities)
        ? options =>
            ctx.client.notify('session/update', {
              sessionId: session.sessionId,
              update: {
                sessionUpdate: 'config_option_update',
                configOptions: toV1ConfigOptions(options, this.capabilities),
              },
            })
        : undefined,
      notifySessionInfo: title =>
        ctx.client.notify('session/update', {
          sessionId: session.sessionId,
          update: { sessionUpdate: 'session_info_update', title },
        }),
    });
    await notifyCommands();
    return {
      sessionId: session.sessionId,
      configOptions: toV1ConfigOptions(
        toConfigOptions(session.agent),
        this.capabilities
      ),
    };
  }

  private setConfigOption(
    ctx: v1.AgentRequestContext<v1.SetSessionConfigOptionRequest>
  ): v1.SetSessionConfigOptionResponse {
    rejectChildSession(
      this.engine.childSessions,
      ctx.params.sessionId,
      'session/set_config_option'
    );
    const lookup = this.engine.sessions.get(ctx.params.sessionId);
    if (!lookup.hasValue()) {
      throw v1.RequestError.sessionNotFound(ctx.params.sessionId);
    }
    const session = lookup.value();
    applyConfigOption(session.agent, toNeutralConfigOptionRequest(ctx.params));
    logSession(
      session.sessionId,
      'session/set_config_option',
      'sessionId',
      session.sessionId,
      'configId',
      ctx.params.configId
    );
    return {
      configOptions: toV1ConfigOptions(
        toConfigOptions(session.agent),
        this.capabilities
      ),
    };
  }

  protected async prompt(
    ctx: v1.AgentRequestContext<v1.PromptRequest>
  ): Promise<v1.PromptResponse> {
    rejectChildSession(
      this.engine.childSessions,
      ctx.params.sessionId,
      'session/prompt'
    );
    const lookup = this.engine.sessions.get(ctx.params.sessionId);
    if (!lookup.hasValue()) {
      throw v1.RequestError.sessionNotFound(ctx.params.sessionId);
    }
    const session = lookup.value();
    // Validation happens before the turn is queued, so a rejected prompt
    // leaves no half-initialised turn behind.
    const prompt = joinContentBlockText(ctx.params.prompt);
    logSession(
      session.sessionId,
      'session/prompt',
      'sessionId',
      session.sessionId,
      'blocks',
      ctx.params.prompt.length
    );
    const outcome = await session.enqueueTurn(turn =>
      this.runTurn(session, ctx, turn, prompt)
    );
    // v1's `StopReason` has no `error`: a failed turn surfaces as the JSON-RPC
    // error response instead.
    if (isNotNil(outcome.error)) {
      throw new v1.RequestError(outcome.error.code, outcome.error.message);
    }
    // The boundary cast is exact: the error outcome is thrown away above, so
    // every remaining stop reason is a v1 one.
    return {
      stopReason: outcome.stopReason as v1.StopReason,
    };
  }

  private runTurn(
    session: Session,
    ctx: v1.AgentRequestContext<v1.PromptRequest>,
    turn: AbortController,
    prompt: PromptContent
  ): Promise<TurnOutcome> {
    // A turn queued while the session was cancelled starts aborted: it
    // resolves as cancelled instead of running a prompt the client withdrew.
    if (turn.signal.aborted) {
      return Promise.resolve({ stopReason: AcpStopReason.CANCELLED });
    }
    const capabilities = this.capabilities;
    const sink = new V1UpdateSink(ctx.client, capabilities);
    return new TurnRunner(session, {
      prompt,
      promptMessageId: crypto.randomUUID(),
      sink,
      client: ctx.client,
      elicitationCapability: this.engine.elicitationCapability,
      childSessions: this.engine.childSessions,
      toPermissionPayload: toV1PermissionPayload(sink),
      childSessionsAdvertised: hasSubagentCapability(capabilities),
    }).run(turn);
  }

  protected cancel(
    ctx: v1.AgentNotificationContext<v1.CancelNotification>
  ): void {
    if (this.engine.childSessions.isChildSession(ctx.params.sessionId)) {
      // Children advertise no `capabilities.cancel`, so the cancel is ignored
      // rather than disturbing the parent's work.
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
    // v1 has no held-prompt sweep: prompts resolve at completion, so a cancel
    // only interrupts the live and queued turns, each of which resolves with
    // `stopReason: "cancelled"`.
    session.interruptTurns();
  }
}

/** Whether the client advertised the `session.configOptions` capability, which
 *  gates the `config_option_update` notification in v1. */
function hasConfigOptions(
  capabilities: v1.ClientCapabilities | undefined
): boolean {
  return isNotNil(capabilities?.session?.configOptions);
}

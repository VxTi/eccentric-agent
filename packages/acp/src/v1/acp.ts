import {
  agent,
  PROTOCOL_VERSION,
  RequestError,
  ClientApp,
  type AgentApp,
  type AgentConnectOptions,
  type AgentConnection,
  type AgentNotificationContext,
  type AgentRequestContext,
  type CancelNotification,
  type ClientCapabilities,
  type InitializeResponse,
  type McpCapabilities,
  type NewSessionRequest,
  type NewSessionResponse,
  type PromptCapabilities,
  type PromptRequest,
  type PromptResponse,
  type SetSessionConfigOptionRequest,
  type SetSessionConfigOptionResponse,
  type Stream,
} from '@agentclientprotocol/sdk';
import { AgentMetadata, type Session } from '@eccentric-agent/core';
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
import { AcpStopReason, type AcpAgentFactory } from '../common/types';
import { PACKAGE_VERSION } from '../version';

/** The prompt capabilities advertised at `initialize` (v1): text and
 *  `resource_link` blocks are the baseline, nothing else is advertised, so
 *  nothing else is accepted by `session/prompt`. */
const PROMPT_CAPABILITIES: PromptCapabilities = {};

/** The MCP capabilities advertised at `initialize` (v1): stdio is baseline in
 *  v1 and the capability object only has `http`/`sse` switches, so the
 *  advertisement is empty. */
const MCP_CAPABILITIES: McpCapabilities = {};

export interface AcpV1Params {
  agentFactory?: AcpAgentFactory;
  /** An engine to serve on instead of a private one: the dual-stack router
   *  builds the version adapters over one engine, so its registries and
   *  connection state stay shared. */
  engine?: AgentEngine;
}

/** The v1 app: the thin adapter that registers the v1 handlers over the
 *  version-neutral engine and serves the engine's turns through the v1
 *  update sink. Its `session/prompt` completes with the turn (v1's response
 *  contract), unlike v2's insertion acknowledgment. */
export class AcpV1 {
  private readonly app: AgentApp;
  private readonly engine: AgentEngine;
  /** The client capabilities advertised at `initialize`, gating the v1-only
   *  updates for the connection's lifetime. */
  private capabilities?: ClientCapabilities;

  constructor(params: AcpV1Params = {}) {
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

    this.app.onRequest('initialize', ctx => {
      // The router fabricates v1 capabilities when a client downgrades from
      // v2 (fs/terminal false, `configOptions.boolean: {}`, `plan: {}`), so
      // the raw declaration is logged for live debugging instead of being
      // taken at face value beyond the normal gating.
      log(
        'initialize',
        'client',
        ctx.params.clientInfo,
        'protocolVersion',
        ctx.params.protocolVersion,
        'clientCapabilities',
        ctx.params.clientCapabilities
      );
      this.capabilities = ctx.params.clientCapabilities;
      this.engine.captureElicitationCapability(
        ctx.params.clientCapabilities?.elicitation ?? undefined
      );
      const response: InitializeResponse = {
        protocolVersion: PROTOCOL_VERSION,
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
      return response;
    });

    this.app.onRequest('session/new', ctx => this.newSession(ctx));

    this.app.onRequest('session/set_config_option', ctx =>
      this.setConfigOption(ctx)
    );

    this.app.onRequest('session/prompt', ctx => this.prompt(ctx));

    this.app.onNotification('session/cancel', ctx => this.cancel(ctx));

    this.app.onRequest('session/list', ctx =>
      listSessions({ sessions: this.engine.sessions }, ctx.params)
    );
  }

  private async newSession(
    ctx: AgentRequestContext<NewSessionRequest>
  ): Promise<NewSessionResponse> {
    const capabilities = this.capabilities;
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
      notifyConfigOptions: hasConfigOptions(capabilities)
        ? options =>
            ctx.client.notify('session/update', {
              sessionId: session.sessionId,
              update: {
                sessionUpdate: 'config_option_update',
                configOptions: toV1ConfigOptions(options, capabilities),
              },
            })
        : undefined,
    });
    await notifyCommands();
    return {
      sessionId: session.sessionId,
      configOptions: toV1ConfigOptions(
        toConfigOptions(session.agent),
        capabilities
      ),
    };
  }

  private setConfigOption(
    ctx: AgentRequestContext<SetSessionConfigOptionRequest>
  ): SetSessionConfigOptionResponse {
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

  private async prompt(
    ctx: AgentRequestContext<PromptRequest>
  ): Promise<PromptResponse> {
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
    if (outcome.error !== undefined) {
      throw new RequestError(outcome.error.code, outcome.error.message);
    }
    // The boundary cast is exact: the error outcome is thrown away above, so
    // every remaining stop reason is a v1 one.
    return { stopReason: outcome.stopReason as PromptResponse['stopReason'] };
  }

  private runTurn(
    session: Session,
    ctx: AgentRequestContext<PromptRequest>,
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

  private cancel(ctx: AgentNotificationContext<CancelNotification>): void {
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
  capabilities: ClientCapabilities | undefined
): boolean {
  return capabilities?.session?.configOptions !== undefined;
}

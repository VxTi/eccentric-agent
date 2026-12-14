import {
  PROTOCOL_VERSION,
  RequestError,
  agent,
  type AgentApp,
  type AgentConnection,
  type AgentContext,
  type AgentRequestContext,
  ClientApp,
  type ContentBlock,
  type PromptRequest,
  type PromptResponse,
  type Stream,
} from '@agentclientprotocol/sdk';
import { Agent, AgentEvents } from '@eccentric-agent/core';
import {
  type AssistantMessage,
  type GenericMessage,
  type Message,
  MessageType,
} from '@eccentric-agent/utils';
import { isNil, isNotNil } from '@vxti/typed';
import { log } from './logger';
import { AcpStopReason, type AcpAgentFactory } from './types';

const AGENT_INFO = {
  name: 'eccentric-agent',
  title: 'Eccentric Agent',
  version: '1.0.0',
} as const;

export interface AcpParams {
  agentFactory?: AcpAgentFactory;
}

interface AcpSession {
  agent: Agent;
  controller: AbortController;
  /** Tail of the per-session turn chain: concurrent prompts never interleave. */
  turns: Promise<unknown>;
}

export class ACP {
  private readonly app: AgentApp;
  private readonly factory: AcpAgentFactory;
  private readonly sessions = new Map<string, AcpSession>();
  private connection?: AgentConnection;

  constructor(public readonly params: AcpParams = {}) {
    this.factory = params.agentFactory ?? (props => new Agent(props));
    this.app = agent({ name: AGENT_INFO.name });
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
      connection.signal.addEventListener(
        'abort',
        () => {
          this.sessions.forEach(session => session.controller.abort());
          this.sessions.clear();
          this.connection = undefined;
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
      return {
        protocolVersion: PROTOCOL_VERSION,
        agentInfo: { ...AGENT_INFO },
        agentCapabilities: { promptCapabilities: {} },
        authMethods: [],
      };
    });

    this.app.onRequest('session/new', ctx => {
      const controller = new AbortController();
      const instance = this.factory({
        cwd: ctx.params.cwd,
        signal: controller.signal,
      });
      this.sessions.set(instance.sessionId, {
        agent: instance,
        controller,
        turns: Promise.resolve(),
      });
      log(
        'session/new',
        'cwd',
        ctx.params.cwd,
        'sessionId',
        instance.sessionId
      );
      return { sessionId: instance.sessionId };
    });

    this.app.onRequest('session/prompt', ctx => this.prompt(ctx));

    this.app.onNotification('session/cancel', ctx => {
      log('session/cancel', 'sessionId', ctx.params.sessionId);
      const session = this.sessions.get(ctx.params.sessionId);
      if (isNotNil(session)) session.controller.abort();
    });
  }

  private async prompt(
    ctx: AgentRequestContext<PromptRequest>
  ): Promise<PromptResponse> {
    const session = this.sessions.get(ctx.params.sessionId);
    if (isNil(session)) {
      log(
        'session/prompt',
        'sessionId',
        ctx.params.sessionId,
        'error',
        'sessionNotFound'
      );
      throw RequestError.sessionNotFound(ctx.params.sessionId);
    }
    log(
      'session/prompt',
      'sessionId',
      session.agent.sessionId,
      'blocks',
      ctx.params.prompt.length
    );

    const previous = session.turns;
    const turn = previous.then(() => this.runTurn(session, ctx));
    // Keep the chain alive even when a turn fails, so later prompts still run.
    session.turns = turn.catch(() => undefined);
    return turn;
  }

  private async runTurn(
    session: AcpSession,
    ctx: AgentRequestContext<PromptRequest>
  ): Promise<PromptResponse> {
    // The turn may have been queued behind another one when the session was
    // cancelled; never start a turn for an aborted session.
    if (session.controller.signal.aborted) {
      log(
        'session/prompt',
        'sessionId',
        session.agent.sessionId,
        'stopReason',
        AcpStopReason.CANCELLED
      );
      return { stopReason: AcpStopReason.CANCELLED };
    }

    const instance = session.agent;
    const forwarded = new Map<string, number>();
    const pendingNotifications = new Set<Promise<void>>();
    let stopReason = AcpStopReason.END_TURN;

    const onMessage = (message: Message): void => {
      if (!isForwardable(message)) return;

      // ASSISTANT deltas repeat the full accumulated content under one id, so
      // only the unseen suffix is forwarded; a GENERIC notice arrives complete
      // and the same logic forwards it exactly once per id.
      const forwardedLength = forwarded.get(message.id) ?? 0;
      const delta = message.content.slice(forwardedLength);
      if (delta.length === 0) return;

      forwarded.set(message.id, forwardedLength + delta.length);
      const notification = this.notifyChunk(
        ctx.client,
        instance.sessionId,
        delta
      );
      pendingNotifications.add(notification);
      // A dropped client must not break the running turn, but the failure
      // should stay observable.
      void notification
        .catch(error =>
          log(
            'failed to deliver session/update to client',
            'sessionId',
            instance.sessionId,
            'error',
            error
          )
        )
        .finally(() => pendingNotifications.delete(notification));
    };
    const onInterrupted = (): void => {
      stopReason = AcpStopReason.CANCELLED;
    };

    instance.on(AgentEvents.MESSAGE, onMessage);
    instance.on(AgentEvents.TURN_INTERRUPTED, onInterrupted);
    try {
      await instance.submitMessage(userText(ctx.params.prompt));
      // Await in-flight updates so they are written before the response and
      // reach the client in emission order.
      await Promise.allSettled([...pendingNotifications]);
    } finally {
      instance.off(AgentEvents.MESSAGE, onMessage);
      instance.off(AgentEvents.TURN_INTERRUPTED, onInterrupted);
    }

    log(
      'session/prompt',
      'sessionId',
      instance.sessionId,
      'stopReason',
      stopReason
    );
    return { stopReason };
  }

  private async notifyChunk(
    client: AgentContext,
    sessionId: string,
    text: string
  ): Promise<void> {
    await client.notify('session/update', {
      sessionId,
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text },
      },
    });
  }
}

function isForwardable(
  message: Message
): message is AssistantMessage | GenericMessage {
  return (
    message.type === MessageType.ASSISTANT ||
    message.type === MessageType.GENERIC
  );
}

function userText(prompt: ContentBlock[]): string {
  return prompt
    .filter(block => block.type === 'text')
    .map(block => block.text)
    .join('\n');
}

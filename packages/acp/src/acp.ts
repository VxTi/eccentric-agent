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
  type PermissionOption,
  type PermissionOptionKind,
  type PromptRequest,
  type PromptResponse,
  type SessionUpdate,
  type Stream,
  type ToolCallStatus,
} from '@agentclientprotocol/sdk';
import {
  Agent,
  AgentEvents,
  type CancelledOptionResult,
  emitEvent,
  EventName,
  eventOn,
  type InputOption,
  type SelectedInputOptionResult,
  ToolSelectionOption,
  type UserInputRequest,
} from '@eccentric-agent/core';
import {
  type AssistantMessage,
  type GenericMessage,
  type Message,
  MessageType,
  type ToolCallMessage,
} from '@eccentric-agent/utils';
import { isNil, isNotNil, type NonEmptyArray } from '@vxti/typed';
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
    const announcedToolCalls = new Set<string>();
    const pendingNotifications = new Set<Promise<void>>();
    let stopReason = AcpStopReason.END_TURN;

    // A dropped client must not break the running turn, but the failure
    // should stay observable.
    const track = (notification: Promise<void>): void => {
      pendingNotifications.add(notification);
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

    const forwardMessage = (message: Message): void => {
      if (message.type === MessageType.TOOL_CALL) {
        const announced = announcedToolCalls.has(message.id);
        announcedToolCalls.add(message.id);
        track(
          this.notifyToolCall(
            ctx.client,
            instance.sessionId,
            message,
            announced
          )
        );
        return;
      }
      if (!isForwardable(message)) return;

      // ASSISTANT deltas repeat the full accumulated content under one id, so
      // only the unseen suffix is forwarded; a GENERIC notice arrives complete
      // and the same logic forwards it exactly once per id.
      const forwardedLength = forwarded.get(message.id) ?? 0;
      const delta = message.content.slice(forwardedLength);
      if (delta.length === 0) return;

      forwarded.set(message.id, forwardedLength + delta.length);
      track(this.notifyChunk(ctx.client, instance.sessionId, delta));
    };
    const onInterrupted = (): void => {
      stopReason = AcpStopReason.CANCELLED;
    };

    instance.on(AgentEvents.MESSAGE, forwardMessage);
    instance.on(AgentEvents.TURN_INTERRUPTED, onInterrupted);
    // Tool channels emit on the process-wide bus, which carries no session
    // identity: tool calls (including sub-agent ones) are attributed to
    // whichever turn is running when they arrive.
    const offGlobalMessages = eventOn(EventName.AGENT_MESSAGE, event =>
      forwardMessage(event.detail)
    );
    // No TUI answers input requests in this process: unanswered, an approval
    // would block the turn forever.
    const offInputRequests = eventOn(EventName.REQUEST_INPUT, event => {
      const request = event.detail;
      void this.answerInputRequest(
        ctx.client,
        instance.sessionId,
        request
      ).then(options =>
        emitEvent(EventName.INPUT_RESPONSE, options, request.channelId)
      );
    });
    try {
      await instance.submitMessage(userText(ctx.params.prompt));
      // Await in-flight updates so they are written before the response and
      // reach the client in emission order.
      await Promise.allSettled([...pendingNotifications]);
    } finally {
      instance.off(AgentEvents.MESSAGE, forwardMessage);
      offGlobalMessages();
      offInputRequests();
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

  /** Asks the client for permission on a tool call. Anything that cannot be
   *  answered that way is reported as cancelled, which core treats as a
   *  denial, so the turn always continues. */
  private async answerInputRequest(
    client: AgentContext,
    sessionId: string,
    request: UserInputRequest<ToolSelectionOption>
  ): Promise<InputResponseOptions> {
    const { toolCallId, options } = request;
    if (isNil(toolCallId)) {
      log('input request not supported over ACP', 'sessionId', sessionId);
      return CANCELLED_INPUT;
    }
    try {
      const { outcome } = await client.request('session/request_permission', {
        sessionId,
        toolCall: { toolCallId },
        options: options.map(toPermissionOption),
      });
      log(
        'session/request_permission',
        'sessionId',
        sessionId,
        'toolCallId',
        toolCallId,
        'outcome',
        outcome.outcome === 'selected' ? outcome.optionId : outcome.outcome
      );
      if (outcome.outcome === 'cancelled') return CANCELLED_INPUT;
      const selected = options.find(
        option => option.value === outcome.optionId
      );
      return isNil(selected) ? CANCELLED_INPUT : [selected];
    } catch (error) {
      log(
        'session/request_permission failed',
        'sessionId',
        sessionId,
        'toolCallId',
        toolCallId,
        'error',
        error
      );
      return CANCELLED_INPUT;
    }
  }

  /** Maps core's per-call tool messages onto ACP's tool-call lifecycle: the
   *  first message announces the call with its description as the title,
   *  later ones carry the tool's output as content. */
  private async notifyToolCall(
    client: AgentContext,
    sessionId: string,
    message: ToolCallMessage,
    announced: boolean
  ): Promise<void> {
    const status = toolCallStatus(message);
    const update: SessionUpdate = announced
      ? {
          sessionUpdate: 'tool_call_update',
          toolCallId: message.id,
          status,
          content: [
            {
              type: 'content',
              content: { type: 'text', text: message.content },
            },
          ],
        }
      : {
          sessionUpdate: 'tool_call',
          toolCallId: message.id,
          name: message.toolCallId,
          title: message.content,
          status,
        };
    log(
      'session/update',
      'sessionId',
      sessionId,
      'toolCallId',
      message.id,
      'status',
      status
    );
    await client.notify('session/update', { sessionId, update });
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

type InputResponseOptions =
  | NonEmptyArray<SelectedInputOptionResult>
  | [CancelledOptionResult];

const CANCELLED_INPUT: [CancelledOptionResult] = [{ cancelled: true }];

const PERMISSION_KINDS: Record<ToolSelectionOption, PermissionOptionKind> = {
  [ToolSelectionOption.ALLOW]: 'allow_once',
  [ToolSelectionOption.ALWAYS_ALLOW]: 'allow_always',
  [ToolSelectionOption.DENY]: 'reject_once',
};

function toPermissionOption(
  option: InputOption<ToolSelectionOption>
): PermissionOption {
  return {
    optionId: option.value,
    name: option.label,
    kind: PERMISSION_KINDS[option.value],
  };
}

function toolCallStatus(message: ToolCallMessage): ToolCallStatus {
  if (message.loading === true) return 'in_progress';
  return message.failure ? 'failed' : 'completed';
}

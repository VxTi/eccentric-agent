import type { NonEmptyArray } from '@vxti/typed';
import type { SessionId } from '../session/session';
import type { AppView } from '../types/ui';
import type { Message } from '@eccentric-agent/utils';

export const eventTarget = new EventTarget();

export const enum EventName {
  REQUEST_INPUT = 'request-user-input',
  INPUT_RESPONSE = 'user-input-response',
  REQUEST_VIEW = 'request-view',
  AGENT_MESSAGE = 'agent-message',
  AGENT_REASONING = 'agent-reasoning',
  AGENT_REASONING_DELTA = 'agent-reasoning-delta',
  RESPONSE_TOKENS = 'response-tokens',
  CONTEXT_USAGE = 'context-usage',
  SUBAGENT = 'subagent-state',
}

export interface CancelledOptionResult {
  cancelled: true;
  value?: never;
  label?: never;
}

export interface SelectedInputOptionResult<T = string> {
  cancelled?: false;
  label: string;
  value: T;
}

export type SelectedInputOption<T = string> =
  | CancelledOptionResult
  | SelectedInputOptionResult<T>;

export interface InputOption<T = string> {
  label: string;
  value: T;
  disabled?: boolean;
  disabledReason?: string;
}

/**
 * Reserved `InputOption.id` for free-text answers typed into the input dialog.
 * When a request sets `allowTextInput`, a free-text submission resolves as a
 * single option carrying this id and the typed text as its label. Request
 * authors must not define an option with this id.
 */
export const FREE_TEXT_INPUT_ID = 'free-text';

export const CANCELLED_INPUT_RESULT: [CancelledOptionResult] = [
  { cancelled: true },
];

export interface UserInputRequest<T = string> {
  title?: string;
  description?: string;
  allowMultiple?: boolean;
  /** When true, the dialog offers a row to type a custom free-text answer. */
  allowTextInput?: boolean;
  /** When true, the dialog shows a search field that filters the options as the user types. */
  search?: boolean;
  channelId: string;
  /** The session that issued the request; responses must carry it back. */
  sessionId: SessionId;
  /** Set when the request gates a tool call: the id its messages carry. */
  toolCallId?: string;
  options: InputOption<T>[];
  cancellable?: boolean;
}

export class UserInputRequestEvent<T = any> extends CustomEvent<
  UserInputRequest<T>
> {
  constructor(request: UserInputRequest<T>) {
    super(EventName.REQUEST_INPUT, { detail: request });
  }
}

export class UserInputResponseEvent<T = string> extends CustomEvent<{
  options:
    | NonEmptyArray<SelectedInputOptionResult<T>>
    | [CancelledOptionResult];
  channelId: string;
  sessionId: SessionId;
}> {
  constructor(
    options:
      | NonEmptyArray<SelectedInputOptionResult<T>>
      | [CancelledOptionResult],
    channelId: string,
    sessionId: SessionId
  ) {
    super(EventName.INPUT_RESPONSE, {
      detail: { options, channelId, sessionId },
    });
  }
}

export class RequestAppViewEvent extends CustomEvent<AppView> {
  constructor(kind: AppView) {
    super(EventName.REQUEST_VIEW, { detail: kind });
  }
}

export function requestAppView(view: AppView) {
  emitEvent(EventName.REQUEST_VIEW, view);
}

/**
 * The payload of a global `AGENT_MESSAGE`: the message plus the session that
 * produced it, so consumers can filter by session.
 */
export interface AgentMessagePayload {
  message: Message;
  sessionId: SessionId;
}

export class AgentMessageEvent extends CustomEvent<AgentMessagePayload> {
  constructor(sessionId: SessionId, message: Message) {
    super(EventName.AGENT_MESSAGE, { detail: { message, sessionId } });
  }
}

/**
 * Whether the model is presently producing reasoning. The reasoning text itself
 * is not surfaced yet — the UI derives a fixed indicator from this flag.
 */
export interface ReasoningState {
  active: boolean;
}

export class AgentReasoningEvent extends CustomEvent<
  ReasoningState & { sessionId: SessionId }
> {
  constructor(sessionId: SessionId, detail: ReasoningState) {
    super(EventName.AGENT_REASONING, { detail: { ...detail, sessionId } });
  }
}

/** Accumulated reasoning text under a stable per-block id — the same shape as
 *  the instance-level reasoning delta, carried on the global bus so consumers
 *  that hold no agent reference (e.g. a sub-agent's ACP child session) can
 *  forward it. */
export interface ReasoningText {
  id: string;
  content: string;
}

export class AgentReasoningDeltaEvent extends CustomEvent<
  ReasoningText & { sessionId: SessionId }
> {
  constructor(sessionId: SessionId, detail: ReasoningText) {
    super(EventName.AGENT_REASONING_DELTA, {
      detail: { ...detail, sessionId },
    });
  }
}

export const enum SubagentState {
  RUNNING = 'running',
  IDLE = 'idle',
}

export const enum SubagentStopReason {
  END_TURN = 'end_turn',
  ERROR = 'error',
  CANCELLED = 'cancelled',
}

/** Lifecycle state of a sub-agent session, announced on the process-wide bus
 *  so consumers can present each delegated task as its own session under its
 *  parent. */
export interface SubagentStateChangeEventDetails {
  /** The child session the record describes. */
  sessionId: SessionId;
  /** The session whose delegated task spawned the child. */
  parentSessionId: SessionId;
  /** The delegating tool execution's id (its per-call channel id). */
  toolCallId: string;
  title: string;
  description: string;
  state: SubagentState;
  /** Why the child's foreground work stopped; only present on idle. */
  stopReason?: SubagentStopReason;
}

export class SubagentStateEvent extends CustomEvent<SubagentStateChangeEventDetails> {
  constructor(detail: SubagentStateChangeEventDetails) {
    super(EventName.SUBAGENT, { detail });
  }
}

export interface StepUsage {
  inputTokens?: number;
  outputTokens?: number;
}

/**
 * Response tokens produced since the last reset, summed across every agent
 * (primary and sub-agents). Cumulative — consumers add to their running total;
 * `reset` zeroes it.
 */
export interface ResponseTokensProps {
  output: number;
  reset?: boolean;
}
export class ResponseTokensEvent extends CustomEvent<
  ResponseTokensProps & { sessionId: SessionId }
> {
  constructor(sessionId: SessionId, detail: ResponseTokensProps) {
    super(EventName.RESPONSE_TOKENS, { detail: { ...detail, sessionId } });
  }
}

/**
 * The absolute occupancy of the primary context window after the latest turn:
 * `input` is the size of the prompt last sent (system + conversation), `output`
 * the size of the reply that was appended to it. These are a running snapshot
 * to be *replaced*, not summed — each request re-sends the whole context, so
 * summing per-request figures would multiply the same tokens. Sub-agent work
 * never contributes here; it does not occupy the main window.
 */
export interface ContextUsageProps {
  input: number;
  output: number;
}
export class ContextUsageEvent extends CustomEvent<
  ContextUsageProps & { sessionId: SessionId }
> {
  constructor(sessionId: SessionId, detail: ContextUsageProps) {
    super(EventName.CONTEXT_USAGE, { detail: { ...detail, sessionId } });
  }
}

const EventConstructorRegistry = {
  [EventName.REQUEST_INPUT]: UserInputRequestEvent,
  [EventName.INPUT_RESPONSE]: UserInputResponseEvent,
  [EventName.REQUEST_VIEW]: RequestAppViewEvent,
  [EventName.AGENT_MESSAGE]: AgentMessageEvent,
  [EventName.AGENT_REASONING]: AgentReasoningEvent,
  [EventName.AGENT_REASONING_DELTA]: AgentReasoningDeltaEvent,
  [EventName.RESPONSE_TOKENS]: ResponseTokensEvent,
  [EventName.CONTEXT_USAGE]: ContextUsageEvent,
  [EventName.SUBAGENT]: SubagentStateEvent,
} as const satisfies Record<EventName, any>;

type EventRegistry = {
  [EventName.REQUEST_INPUT]: UserInputRequestEvent;
  [EventName.INPUT_RESPONSE]: UserInputResponseEvent;
  [EventName.REQUEST_VIEW]: RequestAppViewEvent;
  [EventName.AGENT_MESSAGE]: AgentMessageEvent;
  [EventName.AGENT_REASONING]: AgentReasoningEvent;
  [EventName.AGENT_REASONING_DELTA]: AgentReasoningDeltaEvent;
  [EventName.RESPONSE_TOKENS]: ResponseTokensEvent;
  [EventName.CONTEXT_USAGE]: ContextUsageEvent;
  [EventName.SUBAGENT]: SubagentStateEvent;
};

export function subscribeEvent<TEventName extends EventName>(
  name: TEventName,
  handler: (event: EventRegistry[TEventName]) => any
): void {
  eventTarget.addEventListener(name, handler as never);
}

export function unsubscribeEvent<TEventName extends EventName>(
  name: TEventName,
  handler: (event: EventRegistry[TEventName]) => any
): void {
  eventTarget.removeEventListener(name, handler as never);
}

export function eventOn<TEventName extends EventName>(
  name: TEventName,
  handler: (event: EventRegistry[TEventName]) => any
): () => void {
  subscribeEvent(name, handler);

  return () => unsubscribeEvent(name, handler);
}

export function emitEvent<TEventName extends EventName>(
  eventName: TEventName,
  ...parameters: ConstructorParameters<
    (typeof EventConstructorRegistry)[TEventName]
  >
): void {
  eventTarget.dispatchEvent(
    // eslint-disable-next-line
    // @ts-ignore
    new EventConstructorRegistry[eventName](...parameters)
  );
}

import type { EmittableMessage } from '@eccentric-agent/utils';
import type { SessionId } from './session';
import { v7 as uuid } from 'uuid';
import {
  emitEvent,
  EventName,
  type ContextUsageProps,
  type ReasoningState,
  type ReasoningText,
  type ResponseTokensProps,
  type SubagentStateChangeEventDetails,
  type UserInputRequest,
} from '../events/events';

export interface SessionEventEmitter {
  emitMessage(message: EmittableMessage): void;
  emitRequestInput<T>(request: Omit<UserInputRequest<T>, 'sessionId'>): void;

  emitReasoningState(state: ReasoningState): void;
  emitReasoningDelta(text: ReasoningText): void;

  /** Reports response tokens produced since the last reset, as a running sum. */
  emitResponseTokens(props: ResponseTokensProps): void;

  /**
   * Reports the current primary context-window occupancy as an absolute
   * snapshot. Consumers replace their stored value rather than accumulating.
   */
  emitContextUsage(props: ContextUsageProps): void;

  /** Announces a lifecycle-state change of this session's sub-agent. */
  emitSubagentState(
    detail: Omit<SubagentStateChangeEventDetails, 'sessionId'>
  ): void;
}

export function createSessionEventEmitter(
  sessionId: SessionId
): SessionEventEmitter {
  return {
    emitMessage(message: EmittableMessage): void {
      emitEvent(EventName.AGENT_MESSAGE, sessionId, {
        ...message,
        id: message.id ?? uuid(),
      });
    },
    emitRequestInput<T>(request: Omit<UserInputRequest<T>, 'sessionId'>): void {
      emitEvent(EventName.REQUEST_INPUT, { ...request, sessionId });
    },
    emitReasoningState(state: ReasoningState): void {
      emitEvent(EventName.AGENT_REASONING, sessionId, state);
    },
    emitReasoningDelta(delta: ReasoningText): void {
      emitEvent(EventName.AGENT_REASONING_DELTA, sessionId, delta);
    },
    emitResponseTokens(props: ResponseTokensProps): void {
      emitEvent(EventName.RESPONSE_TOKENS, sessionId, props);
    },
    emitContextUsage(props: ContextUsageProps): void {
      emitEvent(EventName.CONTEXT_USAGE, sessionId, props);
    },
    emitSubagentState(
      detail: Omit<SubagentStateChangeEventDetails, 'sessionId'>
    ): void {
      emitEvent(EventName.SUBAGENT, { ...detail, sessionId });
    },
  };
}

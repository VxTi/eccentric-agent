import type { EmittableMessage } from '@eccentric-agent/utils';
import {
  emitEvent,
  EventName,
  type ReasoningState,
  type ReasoningText,
  type UserInputRequest,
} from '../events';

export interface SessionEventEmitter {
  emitMessage(message: EmittableMessage): void;
  emitRequestInput<T>(request: UserInputRequest<T>): void;

  emitReasoningState(state: ReasoningState): void;
  emitReasoningDelta(text: ReasoningText): void;
}

export function createSessionEventEmitter(
  sessionId: string
): SessionEventEmitter {
  return {
    emitMessage(message: EmittableMessage): void {
      emitEvent(EventName.AGENT_MESSAGE, sessionId, message);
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
  };
}

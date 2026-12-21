import type { SessionRef } from '../../session';
import {
  emitEvent,
  EventName,
  type ReasoningState,
  type ReasoningText,
} from '../events';

export function emitReasoningState(
  session: SessionRef,
  state: ReasoningState
): void {
  emitEvent(EventName.AGENT_REASONING, session.sessionId, state);
}

/** Forwards accumulated reasoning text under its stable block id. */
export function emitReasoningDelta(
  session: SessionRef,
  text: ReasoningText
): void {
  emitEvent(EventName.AGENT_REASONING_DELTA, session.sessionId, text);
}

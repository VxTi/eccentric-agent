import type { SessionRef } from '../../session';
import { emitEvent, EventName, type ReasoningState } from '../events';

export function emitReasoningState(
  session: SessionRef,
  state: ReasoningState
): void {
  emitEvent(EventName.AGENT_REASONING, session.sessionId, state);
}

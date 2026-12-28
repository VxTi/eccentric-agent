import { type SessionId } from '../session/common';
import { Session } from '../session/session';

/**
 * A `Session` double built from the real class, so consumers get the full
 * surface (logger, lifetime controller, turn queue, per-session emitter) and
 * its emissions flow through the real session emitter onto the process-wide
 * bus under `sessionId` exactly like a real session's do. The session carries
 * no agent back-reference; a test that needs the pairing builds it itself.
 */
export function mockSession(
  updates: Partial<{
    sessionId: SessionId;
    lifetimeController: AbortController;
  }> = {}
): Session {
  return new Session(updates);
}

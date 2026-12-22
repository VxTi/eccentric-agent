import { vi, type Mock } from 'vitest';
import type { EmittableMessage } from '@eccentric-agent/utils';
import type { SessionRef } from '../session';

type MessagingModule = typeof import('../events/emitters/messaging');

/** One recorded `emitMessage` call: the session it was emitted under and the message. */
export interface RecordedEmission {
  sessionId: string;
  message: EmittableMessage;
}

/**
 * Factory helper for `vi.mock('<path>/events/emitters/messaging', importOriginal =>
 * recordEmitMessage(emitted, importOriginal))`. Spreads the real module and
 * replaces `emitMessage` with a spy that records into `emitted`.
 */
export function recordEmitMessage(
  emitted: RecordedEmission[],
  importOriginal: () => Promise<unknown>
): Promise<MessagingModule> {
  return importOriginal().then(actual => ({
    ...(actual as MessagingModule),
    emitMessage: vi.fn((session: SessionRef, message: EmittableMessage) => {
      emitted.push({ sessionId: session.sessionId, message });
    }),
  }));
}

/**
 * Factory helper for a whole-module `vi.mock('<path>/events/emitters/messaging',
 * () => stubMessaging(emitted))` — no `importOriginal`, so every other export
 * of the mocked module disappears, mirroring the shape tests stub by hand.
 */
export function stubMessaging(emitted: unknown[]): {
  debug: Mock;
  emitMessage: (session: SessionRef, message: unknown) => void;
} {
  return {
    debug: vi.fn(),
    emitMessage: (session: SessionRef, message: unknown) => {
      emitted.push({ sessionId: session.sessionId, message });
    },
  };
}

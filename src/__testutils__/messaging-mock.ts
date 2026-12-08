import { vi, type Mock } from 'vitest';
import type { EmittableMessage } from '../lib/types/messages';

type MessagingModule = typeof import('../lib/events/emitters/messaging');

/**
 * Factory helper for `vi.mock('<path>/events/emitters/messaging', importOriginal =>
 * recordEmitMessage(emitted, importOriginal))`. Spreads the real module and
 * replaces `emitMessage` with a spy that records into `emitted`.
 */
export function recordEmitMessage(
  emitted: EmittableMessage[],
  importOriginal: () => Promise<unknown>
): Promise<MessagingModule> {
  return importOriginal().then(actual => ({
    ...(actual as MessagingModule),
    emitMessage: vi.fn((message: EmittableMessage) => {
      emitted.push(message);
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
  emitMessage: (message: unknown) => void;
} {
  return {
    debug: vi.fn(),
    emitMessage: (message: unknown) => {
      emitted.push(message);
    },
  };
}

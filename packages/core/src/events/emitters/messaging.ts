import { v7 as uuid } from 'uuid';
import { MessageType, type EmittableMessage } from '@eccentric-agent/utils';
import type { SessionRef } from '../../session';
import { emitEvent, EventName } from '../events';

/**
 * Session id for process-level diagnostics no agent produces (e.g. the OAuth
 * flow's debug notices). Distinct from every real session id.
 */
export const PROCESS_SESSION_ID = 'process';

export function emitMessage(
  session: SessionRef,
  message: EmittableMessage
): void {
  emitEvent(EventName.AGENT_MESSAGE, session.sessionId, {
    ...message,
    id: message.id ?? uuid(),
  });
}

export function debug(message: string, ...args: any[]): void {
  if (process.env.NODE_ENV === 'debug') {
    emitMessage(
      { sessionId: PROCESS_SESSION_ID },
      {
        type: MessageType.GENERIC,
        content: `${message} ${args.map(a => JSON.stringify(a)).join(', ')}`,
      }
    );
  }
}

import { v7 as uuid } from 'uuid';
import { MessageType } from '@eccentric-agent/utils';
import { type SessionId } from '../../session/session';
import { emitEvent, EventName } from '../events';

/**
 * Session id for process-level diagnostics no agent produces (e.g. the OAuth
 * flow's debug notices). Distinct from every real session id.
 */
export const PROCESS_SESSION_ID: SessionId = 'process' as SessionId;

export function debug(message: string, ...args: any[]): void {
  if (process.env.NODE_ENV !== 'debug') return;
  // No session exists for process-level diagnostics, so the bus is addressed
  // directly under the synthetic process id.
  emitEvent(EventName.AGENT_MESSAGE, PROCESS_SESSION_ID, {
    type: MessageType.GENERIC,
    id: uuid(),
    content: `${message} ${args.map(a => JSON.stringify(a)).join(', ')}`,
  });
}

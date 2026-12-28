import type { AgentBase, SessionId } from '@eccentric-agent/core';
import type { v2 } from '../acp';
import { toAgentCommands } from '../common/commands';

/** The commands advertised to the client for a session, in the v2 wire
 *  shape. */
export function toAvailableCommands(agent: AgentBase): v2.AvailableCommand[] {
  return toAgentCommands(agent).map(
    (command): v2.AvailableCommand => ({
      ...command,
      type: 'command',
    })
  );
}

/** Delivers the current command list to the client. */
export async function notifyAvailableCommands(
  client: v2.AgentContext,
  agent: AgentBase,
  sessionId: SessionId
): Promise<void> {
  await client.notify('session/update', {
    sessionId,
    update: {
      sessionUpdate: 'available_commands_update',
      availableCommands: toAvailableCommands(agent),
    },
  });
}

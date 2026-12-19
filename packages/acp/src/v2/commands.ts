import {
  type AgentContext,
  type AvailableCommand,
} from '@agentclientprotocol/sdk/experimental/v2';
import { type AgentBase } from '@eccentric-agent/core';
import { toAgentCommands } from '../common/commands';

/** The commands advertised to the client for a session, in the v2 wire
 *  shape. */
export function toAvailableCommands(agent: AgentBase): AvailableCommand[] {
  return toAgentCommands(agent).map(command => ({
    ...command,
    // v2 entries carry a `type` discriminator in their serialized form.
    type: 'command' as const,
  }));
}

/** Delivers the current command list to the client. */
export async function notifyAvailableCommands(
  client: AgentContext,
  agent: AgentBase,
  sessionId: string
): Promise<void> {
  await client.notify('session/update', {
    sessionId,
    update: {
      sessionUpdate: 'available_commands_update',
      availableCommands: toAvailableCommands(agent),
    },
  });
}

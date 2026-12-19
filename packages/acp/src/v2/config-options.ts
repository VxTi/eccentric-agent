import { type SessionConfigOption } from '@agentclientprotocol/sdk/experimental/v2';
import { type AgentBase } from '@eccentric-agent/core';
import { toConfigOptions, type ConfigOption } from '../common/config-options';

/** Maps the neutral option set onto the v2 wire shape: `id` becomes
 *  `configId`, everything else is carried over unchanged. */
export function toV2ConfigOptions(
  options: ConfigOption[]
): SessionConfigOption[] {
  return options.map(({ id, ...option }) => ({ configId: id, ...option }));
}

/** Builds the full current option set for the session in the v2 wire shape.
 *  Config options are baseline in v2, so every client gets them, with
 *  `auto_approve` always as the boolean option. */
export function buildConfigOptions(agent: AgentBase): SessionConfigOption[] {
  return toV2ConfigOptions(toConfigOptions(agent));
}

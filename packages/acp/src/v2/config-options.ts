import type { AbstractAgent } from '@eccentric-agent/core';
import type { v2 } from '../acp';
import { toConfigOptions, type ConfigOption } from '../common/config-options';

/** Maps the neutral option set onto the v2 wire shape: `id` becomes
 *  `configId`, everything else is carried over unchanged. */
export function toV2ConfigOptions(
  options: ConfigOption[]
): v2.SessionConfigOption[] {
  return options.map(({ id, ...option }) => ({ configId: id, ...option }));
}

/** Builds the full current option set for the session in the v2 wire shape.
 *  Config options are baseline in v2, so every client gets them, with
 *  `auto_approve` always as the boolean option. */
export function buildConfigOptions(
  agent: AbstractAgent
): v2.SessionConfigOption[] {
  return toV2ConfigOptions(toConfigOptions(agent));
}

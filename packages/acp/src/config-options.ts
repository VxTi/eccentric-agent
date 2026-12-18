import { RequestError } from '@agentclientprotocol/sdk';
import { type SessionConfigOption } from '@agentclientprotocol/sdk/experimental/v2';
import {
  AgentEvents,
  ConfigKey,
  getModelCatalog,
  ReasoningEffort,
  type AgentBase,
} from '@eccentric-agent/core';
import type { EventCleanupFn } from '@eccentric-agent/utils';
import { compact, isNil, isNonEmptyString } from '@vxti/typed';
import { log } from './logger';

/** The config options this agent exposes over ACP. `IGNORED_FILES` is
 *  deliberately absent: it is not a user control in the TUI today. */
export const CONFIG_OPTION_IDS = {
  MODEL: 'model',
  REASONING_EFFORT: 'reasoning_effort',
  AUTO_APPROVE: 'auto_approve',
} as const;

export type ConfigOptionId =
  (typeof CONFIG_OPTION_IDS)[keyof typeof CONFIG_OPTION_IDS];

const REASONING_EFFORTS: readonly ReasoningEffort[] =
  Object.values(ReasoningEffort);

const AUTO_APPROVE_DESCRIPTION = 'Run tool calls without asking for approval.';

/** One selectable value of a select config option, version-neutrally. */
export interface ConfigOptionChoice {
  value: string;
  name: string;
}

/** The config options this agent exposes, version-neutrally: v2 renames
 *  `id` to `configId` and leaves the boolean type baseline, v1 keeps `id`
 *  and gates the boolean type on the client capability. */
export type ConfigOption =
  | {
      id: ConfigOptionId;
      name: string;
      category: 'model' | 'thought_level';
      type: 'select';
      currentValue: string;
      options: ConfigOptionChoice[];
    }
  | {
      id: ConfigOptionId;
      name: string;
      type: 'boolean';
      description: string;
      currentValue: boolean;
    };

/** The ACP value id for a model: provider-bound models (TensorX, local
 *  servers) carry a `LanguageModel` instance as their id instead of a string,
 *  and cannot be addressed by an ACP select value. */
function toModelValue(model: AgentBase['model']): string {
  const id = model.id;
  return typeof id === 'string' && isNonEmptyString(id) ? id : '';
}

function invalidParams(message: string): RequestError {
  return RequestError.invalidParams(undefined, message);
}

/** Widens `unknown` to the string `isNonEmptyString` expects. */
function isNonEmptyStringValue(value: unknown): value is string {
  return typeof value === 'string' && isNonEmptyString(value);
}

/** Builds the full current option set for the session, version-neutrally. */
export function toConfigOptions(agent: AgentBase): ConfigOption[] {
  return [
    {
      id: CONFIG_OPTION_IDS.MODEL,
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue: toModelValue(agent.model),
      options: compact(
        getModelCatalog().map(model => {
          const value = toModelValue(model);
          if (value === '') return;
          return { value, name: model.label };
        })
      ),
    },
    {
      id: CONFIG_OPTION_IDS.REASONING_EFFORT,
      name: 'Reasoning effort',
      category: 'thought_level',
      type: 'select',
      currentValue: agent.reasoningEffort,
      options: REASONING_EFFORTS.map(effort => ({
        value: effort,
        name: effort,
      })),
    },
    {
      id: CONFIG_OPTION_IDS.AUTO_APPROVE,
      name: 'Auto-approve',
      type: 'boolean',
      description: AUTO_APPROVE_DESCRIPTION,
      currentValue: agent.autoApprove,
    },
  ];
}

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

/** The `session/set_config_option` payload, version-neutrally: v2 carries
 *  the `type` discriminator on every variant, v1's value-id arm omits it. */
export interface SetConfigOptionRequest {
  configId: string;
  type?: string;
  value: unknown;
}

/** Validates and applies a `session/set_config_option` payload. The value is
 *  dispatched on its `type` discriminator: `id` for the select options,
 *  `boolean` for `auto_approve`; unknown ids or values are rejected with
 *  `-32602` (Invalid params). A valid payload is applied through the agent's
 *  own config surface, so its events fire. */
export function applyConfigOption(
  agent: AgentBase,
  request: SetConfigOptionRequest
): void {
  // The discriminator and value are passed as primitives: the request type's
  // unknown-variant arms keep the structured narrowing too loose to dispatch
  // on the object itself.
  const { configId, type, value } = request;
  switch (configId) {
    case CONFIG_OPTION_IDS.MODEL:
      applyModel(agent, type, value);
      return;
    case CONFIG_OPTION_IDS.REASONING_EFFORT:
      applyReasoningEffort(agent, type, value);
      return;
    case CONFIG_OPTION_IDS.AUTO_APPROVE:
      applyAutoApprove(agent, type, value);
      return;
    default:
      throw invalidParams(`Unknown config option \`${configId}\`.`);
  }
}

function applyModel(
  agent: AgentBase,
  type: string | undefined,
  value: unknown
): void {
  if (type !== 'id' || !isNonEmptyStringValue(value)) {
    throw invalidParams('The `model` option expects a value id.');
  }
  const model = getModelCatalog().find(candidate => candidate.id === value);
  if (isNil(model)) {
    throw invalidParams(`Unknown value \`${value}\` for the \`model\` option.`);
  }
  agent.model = model;
}

function applyReasoningEffort(
  agent: AgentBase,
  type: string | undefined,
  value: unknown
): void {
  if (
    type !== 'id' ||
    !isNonEmptyStringValue(value) ||
    !REASONING_EFFORTS.includes(value as ReasoningEffort)
  ) {
    throw invalidParams(
      `Unknown value for the \`reasoning_effort\` option: ${JSON.stringify(value)}.`
    );
  }
  agent.setConfigValue(ConfigKey.REASONING_EFFORT, value as ReasoningEffort);
}

/** The boolean option only accepts the boolean discriminator. */
function applyAutoApprove(
  agent: AgentBase,
  type: string | undefined,
  value: unknown
): void {
  if (type !== 'boolean' || typeof value !== 'boolean') {
    throw invalidParams('The `auto_approve` option expects a boolean value.');
  }
  agent.setConfigValue(ConfigKey.AUTO_APPROVE, value);
}

/** Subscribes to the agent's config and model changes and reports each one to
 *  the client as a config option update. The events are agent-instance
 *  emissions, so the subscription only ever sees this session's changes.
 *  `send` receives the neutral option set; the version adapter maps it onto
 *  its wire shape. Returns a detach function. */
export function watchConfigOptions(
  agent: AgentBase,
  send: (options: ConfigOption[]) => Promise<void> | void
): EventCleanupFn {
  const notify = (): void => {
    void Promise.resolve(send(toConfigOptions(agent))).catch(error =>
      log('failed to deliver config_option_update to client', 'error', error)
    );
  };
  const onConfigChange = (key: ConfigKey): void => {
    // Model changes arrive as MODEL_CHANGE; IGNORED_FILES is not exposed.
    if (key === ConfigKey.REASONING_EFFORT || key === ConfigKey.AUTO_APPROVE) {
      notify();
    }
  };
  agent.on(AgentEvents.CONFIG_CHANGE, onConfigChange);
  agent.on(AgentEvents.MODEL_CHANGE, notify);
  return () => {
    agent.off(AgentEvents.CONFIG_CHANGE, onConfigChange);
    agent.off(AgentEvents.MODEL_CHANGE, notify);
  };
}

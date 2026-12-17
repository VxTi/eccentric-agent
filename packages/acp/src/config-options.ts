import {
  RequestError,
  type SessionConfigOption,
} from '@agentclientprotocol/sdk';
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

/** Builds the full current option set for the session. The boolean option is
 *  only offered to clients that advertised boolean support. */
export function buildConfigOptions(
  agent: AgentBase,
  supportsBoolean: boolean
): SessionConfigOption[] {
  const options: SessionConfigOption[] = [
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
  ];
  if (supportsBoolean) {
    options.push({
      id: CONFIG_OPTION_IDS.AUTO_APPROVE,
      name: 'Auto-approve',
      type: 'boolean',
      currentValue: agent.autoApprove,
    });
  }
  return options;
}

/** Validates and applies a `session/set_config_option` payload. Unknown ids
 *  or values are rejected with `-32602` (Invalid params); a valid payload is
 *  applied through the agent's own config surface, so its events fire. */
export function applyConfigOption(
  agent: AgentBase,
  configId: string,
  value: string | boolean,
  supportsBoolean: boolean
): void {
  switch (configId) {
    case CONFIG_OPTION_IDS.MODEL:
      applyModel(agent, value);
      return;
    case CONFIG_OPTION_IDS.REASONING_EFFORT:
      applyReasoningEffort(agent, value);
      return;
    case CONFIG_OPTION_IDS.AUTO_APPROVE:
      applyAutoApprove(agent, value, supportsBoolean);
      return;
    default:
      throw invalidParams(`Unknown config option \`${configId}\`.`);
  }
}

function applyModel(agent: AgentBase, value: string | boolean): void {
  if (typeof value !== 'string') {
    throw invalidParams('The `model` option expects a value id.');
  }
  const model = getModelCatalog().find(candidate => candidate.id === value);
  if (isNil(model)) {
    throw invalidParams(`Unknown value \`${value}\` for the \`model\` option.`);
  }
  agent.model = model;
}

function applyReasoningEffort(agent: AgentBase, value: string | boolean): void {
  if (
    typeof value !== 'string' ||
    !REASONING_EFFORTS.includes(value as ReasoningEffort)
  ) {
    throw invalidParams(
      `Unknown value for the \`reasoning_effort\` option: ${JSON.stringify(value)}.`
    );
  }
  agent.setConfigValue(ConfigKey.REASONING_EFFORT, value as ReasoningEffort);
}

function applyAutoApprove(
  agent: AgentBase,
  value: string | boolean,
  supportsBoolean: boolean
): void {
  if (!supportsBoolean || typeof value !== 'boolean') {
    throw invalidParams('The `auto_approve` option expects a boolean value.');
  }
  agent.setConfigValue(ConfigKey.AUTO_APPROVE, value);
}

/** Subscribes to the agent's config and model changes and reports each one to
 *  the client as a `config_option_update`. The events are agent-instance
 *  emissions, so the subscription only ever sees this session's changes.
 *  Returns a detach function. */
export function watchConfigOptions(
  agent: AgentBase,
  supportsBoolean: boolean,
  send: (options: SessionConfigOption[]) => Promise<void> | void
): EventCleanupFn {
  const notify = (): void => {
    void Promise.resolve(
      send(buildConfigOptions(agent, supportsBoolean))
    ).catch(error =>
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

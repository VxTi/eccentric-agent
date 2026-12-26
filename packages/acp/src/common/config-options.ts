import { RequestError } from '@agentclientprotocol/sdk';
import {
  AgentEvents,
  ConfigKey,
  getModelCatalog,
  ReasoningEffort,
  type AgentBase,
  type AgentInstance,
} from '@eccentric-agent/core';
import type { EventCleanupFn } from '@eccentric-agent/utils';
import { compact, isNil, isNonEmptyString } from '@vxti/typed';
import * as z from 'zod';

/** The config options this agent exposes over ACP. `IGNORED_FILES` is
 *  deliberately absent: it is not a user control in the TUI today. */
export enum ConfigOptionId {
  MODEL = 'model',
  REASONING_EFFORT = 'reasoning_effort',
  AUTO_APPROVE = 'auto_approve',
}

const REASONING_EFFORTS: ReasoningEffort[] = Object.values(ReasoningEffort);

const AUTO_APPROVE_DESCRIPTION = 'Run tool calls without asking for approval.';

export interface ConfigOptionChoice {
  value: string;
  name: string;
}

interface IConfigOption {
  id: ConfigOptionId;
  name: string;
}

interface BooleanConfigOption extends IConfigOption {
  type: 'boolean';
  description: string;
  currentValue: boolean;
}

interface SelectConfigOption extends IConfigOption {
  type: 'select';
  category: 'model' | 'thought_level';
  options: ConfigOptionChoice[];
  currentValue: string;
}

export type ConfigOption = BooleanConfigOption | SelectConfigOption;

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

/** Builds the full current option set for the session, version-neutrally. */
export function toConfigOptions(agent: AgentBase): ConfigOption[] {
  return [
    {
      id: ConfigOptionId.MODEL,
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
      id: ConfigOptionId.REASONING_EFFORT,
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
      id: ConfigOptionId.AUTO_APPROVE,
      name: 'Auto-approve',
      type: 'boolean',
      description: AUTO_APPROVE_DESCRIPTION,
      currentValue: agent.autoApprove,
    },
  ];
}

/** The `session/set_config_option` payload, version-neutrally: v2 carries
 *  the `type` discriminator on every variant, v1's value-id arm omits it. */
export interface SetConfigOptionRequest {
  configId: string;
  type?: string;
  value: unknown;
}

/** The select options only accept a non-empty string value id. */
const selectOptionRequestSchema = z.object({
  type: z.literal('id'),
  value: z.string().min(1),
});

const reasoningEffortOptionRequestSchema = selectOptionRequestSchema.extend({
  value: z.enum(ReasoningEffort),
});

/** The boolean option only accepts the boolean discriminator. */
const autoApproveOptionRequestSchema = z.object({
  type: z.literal('boolean'),
  value: z.boolean(),
});

/** Validates and applies a `session/set_config_option` payload. The payload
 *  is parsed against a per-option schema: `id`-discriminated select options,
 *  `boolean` for `auto_approve`; unknown ids or values are rejected with
 *  `-32602` (Invalid params). A valid payload is applied through the agent's
 *  own config surface, so its events fire. */
export function applyConfigOption(
  agent: AgentBase,
  request: SetConfigOptionRequest
): void {
  const { configId } = request;
  switch (configId as ConfigOptionId) {
    case ConfigOptionId.MODEL:
      applyModel(agent, request);
      return;
    case ConfigOptionId.REASONING_EFFORT:
      applyReasoningEffort(agent, request);
      return;
    case ConfigOptionId.AUTO_APPROVE:
      applyAutoApprove(agent, request);
      return;
    default:
      throw invalidParams(`Unknown config option \`${configId}\`.`);
  }
}

function parseConfigRequest<Schema extends z.ZodType>(
  schema: Schema,
  request: SetConfigOptionRequest,
  message: string
): z.infer<Schema> {
  const result = schema.safeParse(request);
  if (!result.success) throw invalidParams(message);
  return result.data;
}

function applyModel(agent: AgentBase, request: SetConfigOptionRequest): void {
  const { value } = parseConfigRequest(
    selectOptionRequestSchema,
    request,
    'The `model` option expects a value id.'
  );
  const model = getModelCatalog().find(candidate => candidate.id === value);
  if (isNil(model)) {
    throw invalidParams(`Unknown value \`${value}\` for the \`model\` option.`);
  }
  agent.model = model;
}

function applyReasoningEffort(
  agent: AgentBase,
  request: SetConfigOptionRequest
): void {
  const { value } = parseConfigRequest(
    reasoningEffortOptionRequestSchema,
    request,
    'The `reasoning_effort` option expects a reasoning effort value id.'
  );
  agent.setConfigValue(ConfigKey.REASONING_EFFORT, value);
}

function applyAutoApprove(
  agent: AgentBase,
  request: SetConfigOptionRequest
): void {
  const { value } = parseConfigRequest(
    autoApproveOptionRequestSchema,
    request,
    'The `auto_approve` option expects a boolean value.'
  );
  agent.setConfigValue(ConfigKey.AUTO_APPROVE, value);
}

/** Subscribes to the agent's config and model changes and reports each one to
 *  the client as a config option update. The events are agent-instance
 *  emissions, so the subscription only ever sees this session's changes.
 *  `send` receives the neutral option set; the version adapter maps it onto
 *  its wire shape. Returns a detach function. */
export function watchConfigOptions(
  instance: AgentInstance,
  send: (options: ConfigOption[]) => Promise<void> | void
): EventCleanupFn {
  const { session, agent } = instance;
  const notify = (): void => {
    void Promise.resolve(send(toConfigOptions(agent))).catch(error =>
      session.logger.log(
        'failed to deliver config_option_update to client',
        'error',
        error
      )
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

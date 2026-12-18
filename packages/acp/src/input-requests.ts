import {
  type AgentContext,
  type CreateElicitationRequest,
  type CreateElicitationResponse,
  type ElicitationCapabilities,
  type ElicitationPropertySchema,
  type ElicitationSchema,
  type EnumOption,
} from '@agentclientprotocol/sdk';
import {
  FREE_TEXT_INPUT_ID,
  type CancelledOptionResult,
  type InputOption,
  type SelectedInputOptionResult,
  type Session,
  type ToolSelectionOption,
  type UserInputRequest,
} from '@eccentric-agent/core';
import {
  isNil,
  isNonEmptyArray,
  isNotNil,
  type NonEmptyArray,
} from '@vxti/typed';
import { logSession } from './logger';
import { toPermissionOption } from './update-mapper';

export type InputResponseOptions =
  | NonEmptyArray<SelectedInputOptionResult>
  | [CancelledOptionResult];

export const CANCELLED_INPUT: [CancelledOptionResult] = [{ cancelled: true }];

const ELICITATION_CHOICE = 'choice';
const ELICITATION_CHOICES = 'choices';
const ELICITATION_TEXT = 'text';

type AcceptedElicitation = Extract<
  CreateElicitationResponse,
  { action: 'accept' }
>;

/** Answers a core `REQUEST_INPUT` over ACP. A request that gates a tool call
 *  maps to `session/request_permission`. Any other request maps to
 *  `elicitation/create` when the client advertised form elicitation, and is
 *  reported as cancelled otherwise — core treats a cancellation as a denial,
 *  so the turn always continues either way. */
export async function answerInputRequest(
  client: AgentContext,
  session: Session,
  request: UserInputRequest,
  elicitation?: ElicitationCapabilities
): Promise<InputResponseOptions> {
  if (isNotNil(request.toolCallId)) {
    return requestPermissionFromClient(
      client,
      session,
      request as UserInputRequest<ToolSelectionOption>
    );
  }
  if (isNil(elicitation?.form)) {
    logSession(
      session.sessionId,
      'input request not supported over ACP',
      'sessionId',
      session.sessionId
    );
    return CANCELLED_INPUT;
  }
  try {
    const reply = await client.request(
      'elicitation/create',
      toElicitationRequest(session, request)
    );
    logSession(
      session.sessionId,
      'elicitation/create',
      'sessionId',
      session.sessionId,
      'action',
      reply.action
    );
    return toInputResponse(request, reply);
  } catch (error) {
    logSession(
      session.sessionId,
      'elicitation/create failed',
      'sessionId',
      session.sessionId,
      'error',
      error
    );
    return CANCELLED_INPUT;
  }
}

/** Asks the client for permission on a tool call. Anything that cannot be
 *  answered that way is reported as cancelled, which core treats as a
 *  denial, so the turn always continues. */
export async function requestPermissionFromClient(
  client: AgentContext,
  session: Session,
  request: UserInputRequest<ToolSelectionOption>
): Promise<InputResponseOptions> {
  const { toolCallId, options } = request;
  if (isNil(toolCallId)) {
    logSession(
      session.sessionId,
      'input request not supported over ACP',
      'sessionId',
      session.sessionId
    );
    return CANCELLED_INPUT;
  }
  try {
    const { outcome } = await client.request('session/request_permission', {
      sessionId: session.sessionId,
      toolCall: { toolCallId },
      options: options.map(toPermissionOption),
    });
    logSession(
      session.sessionId,
      'session/request_permission',
      'sessionId',
      session.sessionId,
      'toolCallId',
      toolCallId,
      'outcome',
      outcome.outcome === 'selected' ? outcome.optionId : outcome.outcome
    );
    if (outcome.outcome === 'cancelled') return CANCELLED_INPUT;
    const selected = options.find(
      option => option.value === (outcome.optionId as ToolSelectionOption)
    );
    return isNil(selected) ? CANCELLED_INPUT : [selected];
  } catch (error) {
    logSession(
      session.sessionId,
      'session/request_permission failed',
      'sessionId',
      session.sessionId,
      'toolCallId',
      toolCallId,
      'error',
      error
    );
    return CANCELLED_INPUT;
  }
}

/** Builds the `elicitation/create` payload for a non-tool input request: a
 *  single-choice request becomes a select property, `allowMultiple` a
 *  multi-select, and `allowTextInput` an additional free-text property. */
function toElicitationRequest(
  session: Session,
  request: UserInputRequest
): CreateElicitationRequest {
  const properties: Record<string, ElicitationPropertySchema> = {};
  const required: string[] = [];
  if (request.allowMultiple === true) {
    properties[ELICITATION_CHOICES] = {
      type: 'array',
      minItems: 1,
      items: { anyOf: selectableOptions(request.options).map(toEnumOption) },
    };
  } else {
    properties[ELICITATION_CHOICE] = {
      type: 'string',
      oneOf: selectableOptions(request.options).map(toEnumOption),
    };
    if (request.allowTextInput !== true) required.push(ELICITATION_CHOICE);
  }
  if (request.allowTextInput === true) {
    properties[ELICITATION_TEXT] = { type: 'string' };
  }
  const requestedSchema: ElicitationSchema = {
    type: 'object',
    title: request.title,
    properties,
  };
  if (required.length > 0) requestedSchema.required = required;
  return {
    mode: 'form',
    sessionId: session.sessionId,
    message: request.description ?? request.title ?? 'Input is required.',
    requestedSchema,
  };
}

/** Resolves the core input response from the client's reply: decline, cancel
 *  and any acceptance that yields no usable answer are all cancellations. */
function toInputResponse(
  request: UserInputRequest,
  reply: CreateElicitationResponse
): InputResponseOptions {
  if (reply.action !== 'accept') return CANCELLED_INPUT;
  const { content } = reply as AcceptedElicitation;
  if (isNil(content)) return CANCELLED_INPUT;
  const text = content[ELICITATION_TEXT];
  if (request.allowTextInput === true && isUsableText(text)) {
    return [{ value: FREE_TEXT_INPUT_ID, label: text }];
  }
  if (request.allowMultiple === true) {
    const choices = content[ELICITATION_CHOICES];
    if (!isStringArray(choices)) return CANCELLED_INPUT;
    const results = selectableOptions(request.options)
      .filter(option => choices.includes(option.value))
      .map(option => ({ label: option.label, value: option.value }));
    return isNonEmptyArray(results) ? results : CANCELLED_INPUT;
  }
  const option = selectableOptions(request.options).find(
    candidate => candidate.value === content[ELICITATION_CHOICE]
  );
  return isNil(option)
    ? CANCELLED_INPUT
    : [{ label: option.label, value: option.value }];
}

/** Disabled options are dropped: an elicitation form has no way to mark an
 *  entry unselectable, and offering one would change what the user may pick. */
function selectableOptions<T>(options: InputOption<T>[]): InputOption<T>[] {
  return options.filter(option => option.disabled !== true);
}

function toEnumOption(option: InputOption<string>): EnumOption {
  return isNil(option.disabledReason)
    ? { const: option.value, title: option.label }
    : {
        const: option.value,
        title: option.label,
        description: option.disabledReason,
      };
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string');
}

function isUsableText(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

import {
  type CreateElicitationRequest,
  type CreateElicitationResponse,
  type ElicitationPropertySchema,
  type ElicitationSchema,
  type EnumOption,
  type PermissionOption,
  type RequestPermissionResponse,
  type SendRequestOptions,
} from '@agentclientprotocol/sdk/experimental/v2';
import {
  FREE_TEXT_INPUT_ID,
  type CancelledOptionResult,
  type InputOption,
  type SelectedInputOptionResult,
  type SessionRef,
  type ToolSelectionOption,
  type UserInputRequest,
} from '@eccentric-agent/core';
import {
  isNil,
  isNonEmptyArray,
  isNonEmptyString,
  isNotNil,
  type NonEmptyArray,
} from '@vxti/typed';
import { logSession } from './logger';
import { toPermissionOption } from './update-mapper';
import { type ElicitationCapability } from './types';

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

/** The client surface the input requests go out on, structurally: both
 *  protocol versions' `AgentContext` satisfy it, so the same answering
 *  plumbing serves every version. The replies are re-typed at the two call
 *  sites — the elicitation wire shapes are declared identical in both
 *  versions, and the permission outcome is too. */
export interface InputRequestClient {
  request<Response = unknown>(
    method: string,
    params: unknown,
    options?: SendRequestOptions
  ): Promise<Response>;
}

/** Builds the `session/request_permission` payload for a tool-gated request.
 *  This is the version seam: v2 sends the `title` and the identified
 *  `subject`, v1 sends the announced tool call itself (`toolCall:
 *  ToolCallUpdate`). The permission options are mapped before the builder
 *  runs — `PermissionOption` is identical in both versions. */
export type PermissionPayloadBuilder = (
  session: SessionRef,
  request: UserInputRequest<ToolSelectionOption>,
  permissionOptions: PermissionOption[]
) => unknown;

/** The v2 payload: the request's own title describes the call, and the
 *  subject applies the identified tool call to the client's records — the
 *  call itself is already announced through its own tool-call updates, so
 *  only the id is needed here. */
const toV2PermissionPayload: PermissionPayloadBuilder = (
  session,
  request,
  permissionOptions
) => ({
  sessionId: session.sessionId,
  title: request.title ?? 'Permission required',
  subject: { type: 'tool_call', toolCall: { toolCallId: request.toolCallId } },
  options: permissionOptions,
});

/** What answering an input request needs beyond the request itself. */
export interface AnswerInputRequestOptions {
  /** The client's form-elicitation capability, when advertised at
   *  `initialize`. */
  elicitation?: ElicitationCapability;
  /** The owning turn's abort signal: aborting it sends `$/cancel_request`
   *  for the pending request (v2 §7) and rejects the pending promise with
   *  `-32800`, which lands here as the same cancelled answer. */
  cancellationSignal?: AbortSignal;
  /** The `session/request_permission` payload builder; defaults to the v2
   *  shape. */
  toPermissionPayload?: PermissionPayloadBuilder;
}

/** Answers a core `REQUEST_INPUT` over ACP. A request that gates a tool call
 *  maps to `session/request_permission`. Any other request maps to
 *  `elicitation/create` when the client advertised form elicitation, and is
 *  reported as cancelled otherwise — core treats a cancellation as a denial,
 *  so the turn always continues either way. */
export async function answerInputRequest(
  client: InputRequestClient,
  session: SessionRef,
  request: UserInputRequest,
  options: AnswerInputRequestOptions = {}
): Promise<InputResponseOptions> {
  const { elicitation, cancellationSignal } = options;
  if (isNotNil(request.toolCallId)) {
    return requestPermissionFromClient(
      client,
      session,
      request as UserInputRequest<ToolSelectionOption>,
      options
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
    const reply = await client.request<CreateElicitationResponse>(
      'elicitation/create',
      toElicitationRequest(session, request),
      // `stopWaitingOnCancel` turns the abort into an immediate `-32800`
      // rejection instead of leaving the turn waiting on a user who will
      // never answer cancelled work.
      { cancellationSignal, stopWaitingOnCancel: true }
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
  client: InputRequestClient,
  session: SessionRef,
  request: UserInputRequest<ToolSelectionOption>,
  options: AnswerInputRequestOptions = {}
): Promise<InputResponseOptions> {
  const { toolCallId, options: requestOptions } = request;
  if (isNil(toolCallId)) {
    logSession(
      session.sessionId,
      'input request not supported over ACP',
      'sessionId',
      session.sessionId
    );
    return CANCELLED_INPUT;
  }
  const toPermissionPayload =
    options.toPermissionPayload ?? toV2PermissionPayload;
  try {
    const { outcome } = await client.request<RequestPermissionResponse>(
      'session/request_permission',
      toPermissionPayload(
        session,
        request,
        requestOptions.map(toPermissionOption)
      ),
      // Same contract as the elicitation path: the abort sends
      // `$/cancel_request` and stops the wait (v2 §7).
      {
        cancellationSignal: options.cancellationSignal,
        stopWaitingOnCancel: true,
      }
    );
    if (outcome.outcome !== 'selected') {
      logSession(
        session.sessionId,
        'session/request_permission',
        'sessionId',
        session.sessionId,
        'toolCallId',
        toolCallId,
        'outcome',
        outcome.outcome
      );
      return CANCELLED_INPUT;
    }
    logSession(
      session.sessionId,
      'session/request_permission',
      'sessionId',
      session.sessionId,
      'toolCallId',
      toolCallId,
      'outcome',
      outcome.optionId
    );
    const selected = requestOptions.find(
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
  session: SessionRef,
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
  if (
    request.allowTextInput === true &&
    typeof text === 'string' &&
    isNonEmptyString(text)
  ) {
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

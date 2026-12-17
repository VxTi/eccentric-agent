import { type AgentContext } from '@agentclientprotocol/sdk';
import {
  type CancelledOptionResult,
  type SelectedInputOptionResult,
  type Session,
  type ToolSelectionOption,
  type UserInputRequest,
} from '@eccentric-agent/core';
import { isNil, type NonEmptyArray } from '@vxti/typed';
import { logSession } from './logger';
import { toPermissionOption } from './update-mapper';

export type InputResponseOptions =
  | NonEmptyArray<SelectedInputOptionResult>
  | [CancelledOptionResult];

export const CANCELLED_INPUT: [CancelledOptionResult] = [{ cancelled: true }];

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

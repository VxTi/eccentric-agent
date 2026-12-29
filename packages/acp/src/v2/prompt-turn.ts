import type { PermissionPayloadBuilder } from '../common/input-requests';
import type {
  SessionPromptAcknowledgment,
  SessionPromptRegistry,
} from '../common/prompt-registry';
import { ChildSessionRegistry }          from '../common/sub-agents/child-session-registry';
import type { ElicitationCapability } from '../common/types';
import type { v2 } from '../acp';
import { type AgentInstance } from '@eccentric-agent/core';
import { isNotNil } from '@vxti/typed';
import {
  joinContentBlockText,
  type PromptContent,
} from '../common/content-blocks';
import { TurnRunner } from '../common/turn-runner';
import { V2UpdateSink } from './updates';

/** The v2 payload: the request's own title describes the call, and the
 *  subject applies the identified tool call to the client's records — the
 *  call itself is already announced through its own tool-call updates, so
 *  only the id is needed here. */
const toV2PermissionPayload: PermissionPayloadBuilder = (
  sessionId,
  request,
  permissionOptions
) => ({
  sessionId,
  title: request.title ?? 'Permission required',
  subject: { type: 'tool_call', toolCall: { toolCallId: request.toolCallId } },
  options: permissionOptions,
});

/** Everything `runPrompt` needs beyond the session and its registry. */
export interface RunPromptOptions {
  elicitationCapability?: ElicitationCapability;
  childSessions: ChildSessionRegistry;
}

/** Serializes a prompt behind the session's live turn chain and acknowledges
 *  it with the id of the user message it inserts. The turn runs on the
 *  session's registry pair, which carries the agent the turn drives. */
export async function runPrompt(
  instance: AgentInstance,
  prompts: SessionPromptRegistry,
  ctx: v2.AgentRequestContext<v2.PromptRequest>,
  options: RunPromptOptions
): Promise<v2.PromptResponse> {
  const { elicitationCapability, childSessions } = options;
  const { logger, session } = instance;

  logger.log('session/prompt', 'blocks', ctx.params.prompt.length);
  // Validation happens before a submission is recorded, so a rejected prompt
  // leaves no half-initialised turn behind and leaves its idempotency key
  // unused for a corrected retry.
  const prompt = joinContentBlockText(ctx.params.prompt);
  const key = ctx.params.idempotencyKey ?? undefined;
  if (isNotNil(key)) {
    const insertedMessageId = prompts.getInsertedMessageId(key);
    if (insertedMessageId.hasValue())
      return { messageId: insertedMessageId.value() };
    // A pending submission with the same key shares the first request's
    // outcome: it resolves or fails with it, without queueing a second turn.
    const pendingAcknowledgment = prompts.getPendingAcknowledgment(key);
    if (pendingAcknowledgment.hasValue())
      return pendingAcknowledgment.value().insertionOutcome;
  }
  const acknowledgment = prompts.holdPendingSubmission(
    crypto.randomUUID(),
    key
  );
  // The turn continues past the acknowledgment — `session/prompt` answers at
  // insertion, not at completion — so the turn's own outcome is never the
  // request's: the turn settles the acknowledgment itself and cannot reject.
  session
    .enqueueTurn(turn =>
      runV2Turn(instance, ctx, turn, {
        elicitationCapability,
        prompt,
        acknowledgment,
        prompts,
        childSessions,
      })
    )
    .catch(error =>
      logger.log(
        'prompt turn failed before settling its acknowledgment',
        'error',
        error
      )
    );
  return acknowledgment.insertionOutcome;
}

interface V2TurnOptions {
  elicitationCapability?: ElicitationCapability;
  prompt: PromptContent;
  acknowledgment: SessionPromptAcknowledgment;
  prompts: SessionPromptRegistry;
  childSessions: ChildSessionRegistry;
}

/** Runs one v2 prompt turn. A turn queued when the session was cancelled had
 *  its acknowledgment answered with `-32800` by the cancel sweep, so there is
 *  nothing left to run or report; the sweep covers both cancel paths, which
 *  makes this drop a safety net for an acknowledged-but-aborted turn. */
async function runV2Turn(
  instance: AgentInstance,
  ctx: v2.AgentRequestContext<v2.PromptRequest>,
  turn: AbortController,
  options: V2TurnOptions
): Promise<void> {
  const {
    acknowledgment,
    childSessions,
    elicitationCapability,
    prompt,
    prompts,
  } = options;
  const { logger } = instance;
  if (turn.signal.aborted) {
    prompts.dropPendingAcknowledgment(acknowledgment);
    logger.log('session/prompt dropped before insertion');
    return;
  }
  await new TurnRunner(instance, {
    prompt,
    promptMessageId: acknowledgment.messageId,
    sink: new V2UpdateSink(ctx.client),
    client: ctx.client,
    elicitationCapability,
    childSessions,
    toPermissionPayload: toV2PermissionPayload,
    onPromptAccepted: () => prompts.recordInsertion(acknowledgment),
  }).run(turn);
}

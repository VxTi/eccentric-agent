import {
  type AgentRequestContext,
  type PromptRequest,
  type PromptResponse,
} from '@agentclientprotocol/sdk/experimental/v2';
import { type Session } from '@eccentric-agent/core';
import {
  joinContentBlockText,
  type PromptContent,
} from '../common/content-blocks';
import { type PermissionPayloadBuilder } from '../common/input-requests';
import { logSession } from '../logger';
import { type PromptAck, type PromptRegistry } from '../common/prompt-registry';
import { type ChildSessionRegistry } from '../common/subagents';
import { TurnRunner } from '../common/turn-runner';
import { type ElicitationCapability } from '../common/types';
import { V2UpdateSink } from './update-mapper';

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

/** Everything `runPrompt` needs beyond the session and its registry. */
export interface RunPromptOptions {
  elicitationCapability?: ElicitationCapability;
  childSessions: ChildSessionRegistry;
}

/** Serializes a prompt behind the session's live turn chain and acknowledges
 *  it with the id of the user message it inserts. */
export async function runPrompt(
  session: Session,
  prompts: PromptRegistry,
  ctx: AgentRequestContext<PromptRequest>,
  options: RunPromptOptions
): Promise<PromptResponse> {
  const { elicitationCapability, childSessions } = options;
  logSession(
    session.sessionId,
    'session/prompt',
    'sessionId',
    session.sessionId,
    'blocks',
    ctx.params.prompt.length
  );
  // Validation happens before a submission is recorded, so a rejected prompt
  // leaves no half-initialised turn behind and leaves its idempotency key
  // unused for a corrected retry.
  const prompt = joinContentBlockText(ctx.params.prompt);
  const key = ctx.params.idempotencyKey ?? undefined;
  if (key !== undefined) {
    const inserted = prompts.messageIdOf(key);
    if (inserted.hasValue()) return { messageId: inserted.value() };
    // A held submission with the same key shares the first request's
    // outcome: it resolves or fails with it, without queueing a second turn.
    const held = prompts.heldAckOf(key);
    if (held.hasValue()) return held.value().response;
  }
  const ack = prompts.hold(crypto.randomUUID(), key);
  // The turn continues past the acknowledgment — `session/prompt` answers at
  // insertion, not at completion — so the turn's own outcome is never the
  // request's: the turn settles the acknowledgment itself and cannot reject.
  session
    .enqueueTurn(turn =>
      runV2Turn(session, ctx, turn, {
        elicitationCapability,
        prompt,
        ack,
        prompts,
        childSessions,
      })
    )
    .catch(error =>
      logSession(
        session.sessionId,
        'prompt turn failed before settling its acknowledgment',
        'sessionId',
        session.sessionId,
        'error',
        error
      )
    );
  return ack.response;
}

interface V2TurnOptions {
  elicitationCapability?: ElicitationCapability;
  prompt: PromptContent;
  ack: PromptAck;
  prompts: PromptRegistry;
  childSessions: ChildSessionRegistry;
}

/** Runs one v2 prompt turn. A turn queued when the session was cancelled had
 *  its acknowledgment answered with `-32800` by the cancel sweep, so there is
 *  nothing left to run or report; the sweep covers both cancel paths, which
 *  makes this drop a safety net for an acknowledged-but-aborted turn. */
async function runV2Turn(
  session: Session,
  ctx: AgentRequestContext<PromptRequest>,
  turn: AbortController,
  options: V2TurnOptions
): Promise<void> {
  const { ack, childSessions, elicitationCapability, prompt, prompts } =
    options;
  if (turn.signal.aborted) {
    prompts.dropHeld(ack);
    logSession(
      session.sessionId,
      'session/prompt dropped before insertion',
      'sessionId',
      session.sessionId
    );
    return;
  }
  await new TurnRunner(session, {
    prompt,
    promptMessageId: ack.messageId,
    sink: new V2UpdateSink(ctx.client),
    client: ctx.client,
    elicitationCapability,
    childSessions,
    toPermissionPayload: toV2PermissionPayload,
    onPromptAccepted: () => prompts.insert(ack),
  }).run(turn);
}

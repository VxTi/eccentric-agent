import {
  type AnyMessage,
  type CancelRequestNotification,
  type ClientCapabilities,
  type ClientContext,
  type CreateElicitationRequest,
  type ElicitationSchema,
  type UpdateSessionNotification,
} from '@agentclientprotocol/sdk/experimental/v2';
import {
  FREE_TEXT_INPUT_ID,
  ToolSelectionOption,
  type SessionId,
} from '@eccentric-agent/core';
import {
  type MockAgent,
  type MockAgentProps,
} from '@eccentric-agent/core/__testutils__/mock-agent';
import { makeAcpV2Harness } from '../__testutils__/acp-fixtures';
import { describe, expect, it, vi } from 'vitest';
import { initializeV2, newSession } from '../__testutils__';

const ELICITATION_FORM: ClientCapabilities = { elicitation: { form: {} } };
const ELICITATION_URL_ONLY: ClientCapabilities = { elicitation: { url: {} } };

/** The `$/cancel_request` notifications on the wire, in order. */
function cancelRequestsOf(wire: AnyMessage[]): CancelRequestNotification[] {
  return wire
    .filter(
      (message): message is AnyMessage & { method: string; params: unknown } =>
        'method' in message && message.method === '$/cancel_request'
    )
    .map(message => message.params as CancelRequestNotification);
}

type StateUpdateUpdate = Extract<
  UpdateSessionNotification['update'],
  { sessionUpdate: 'state_update' }
>;

function stateUpdatesOf(
  updates: UpdateSessionNotification[],
  sessionId: SessionId
): StateUpdateUpdate[] {
  return updates
    .filter(update => update.sessionId === sessionId)
    .map(update => update.update)
    .filter(
      (update): update is StateUpdateUpdate =>
        update.sessionUpdate === 'state_update'
    );
}

/** The insertion ack resolves before the turn finishes: the turn's last
 *  update is its final idle snapshot, so waiting for it keeps assertions
 *  about the turn's traffic deterministic. */
async function awaitTurnEnd(
  updates: UpdateSessionNotification[],
  sessionId: SessionId
): Promise<void> {
  await vi.waitFor(() =>
    expect(stateUpdatesOf(updates, sessionId).at(-1)?.state).toBe('idle')
  );
}

async function prompt(
  agent: ClientContext,
  updates: UpdateSessionNotification[],
  sessionId: SessionId
): Promise<void> {
  await agent.request('session/prompt', {
    sessionId,
    prompt: [{ type: 'text', text: 'hi' }],
  });
  await awaitTurnEnd(updates, sessionId);
}

function optionsRequest(
  updates: Partial<MockAgentProps['inputRequest']> = {}
): NonNullable<MockAgentProps['inputRequest']> {
  return {
    title: 'Choose',
    description: 'Pick a door',
    options: [
      { label: 'Door A', value: 'a' },
      { label: 'Door B', value: 'b' },
    ],
    ...updates,
  };
}

function requireMock(mocks: MockAgent[]): MockAgent {
  const mock = mocks[0];
  if (!mock) throw new Error('mock agent was not created');
  return mock;
}

/** The agent only sends form elicitations; the union type just does not know. */
function schemaOf(request: CreateElicitationRequest): ElicitationSchema {
  return (request as Extract<CreateElicitationRequest, { mode: 'form' }>)
    .requestedSchema;
}

describe('ACP elicitation input requests', () => {
  it('maps a non-tool single-choice request to a form elicitation and resolves the choice', async () => {
    const { agent, mocks, updates, elicitationRequests, close } =
      makeAcpV2Harness({
        mock: { inputRequest: optionsRequest() },
        answerElicitation: () => ({
          action: 'accept',
          content: { choice: 'b' },
        }),
      });
    await initializeV2(agent, ELICITATION_FORM);
    const sessionId = await newSession(agent);

    await prompt(agent, updates, sessionId);

    expect(elicitationRequests).toEqual([
      {
        mode: 'form',
        sessionId,
        message: 'Pick a door',
        requestedSchema: {
          type: 'object',
          title: 'Choose',
          required: ['choice'],
          properties: {
            choice: {
              type: 'string',
              oneOf: [
                { const: 'a', title: 'Door A' },
                { const: 'b', title: 'Door B' },
              ],
            },
          },
        },
      },
    ]);
    expect(requireMock(mocks).inputAnswer).toEqual([
      { label: 'Door B', value: 'b' },
    ]);
    close();
  });

  it('maps allowMultiple to a multi-select property and resolves the selected options', async () => {
    const { agent, mocks, updates, elicitationRequests, close } =
      makeAcpV2Harness({
        mock: {
          inputRequest: optionsRequest({
            options: [
              { label: 'Door A', value: 'a' },
              { label: 'Door B', value: 'b' },
              { label: 'Door C', value: 'c' },
            ],
            allowMultiple: true,
          }),
        },
        answerElicitation: () => ({
          action: 'accept',
          content: { choices: ['c', 'a'] },
        }),
      });
    await initializeV2(agent, ELICITATION_FORM);
    const sessionId = await newSession(agent);

    await prompt(agent, updates, sessionId);

    expect(schemaOf(elicitationRequests[0]!)).toEqual({
      type: 'object',
      title: 'Choose',
      properties: {
        choices: {
          type: 'array',
          minItems: 1,
          items: {
            anyOf: [
              { const: 'a', title: 'Door A' },
              { const: 'b', title: 'Door B' },
              { const: 'c', title: 'Door C' },
            ],
          },
        },
      },
    });
    expect(requireMock(mocks).inputAnswer).toEqual([
      { label: 'Door A', value: 'a' },
      { label: 'Door C', value: 'c' },
    ]);
    close();
  });

  it('maps allowTextInput to a free-text property and resolves the typed text', async () => {
    const { agent, mocks, updates, elicitationRequests, close } =
      makeAcpV2Harness({
        mock: { inputRequest: optionsRequest({ allowTextInput: true }) },
        answerElicitation: () => ({
          action: 'accept',
          content: { text: 'the purple door' },
        }),
      });
    await initializeV2(agent, ELICITATION_FORM);
    const sessionId = await newSession(agent);

    await prompt(agent, updates, sessionId);

    expect(schemaOf(elicitationRequests[0]!)).toEqual({
      type: 'object',
      title: 'Choose',
      properties: {
        choice: {
          type: 'string',
          oneOf: [
            { const: 'a', title: 'Door A' },
            { const: 'b', title: 'Door B' },
          ],
        },
        text: { type: 'string' },
      },
    });
    expect(requireMock(mocks).inputAnswer).toEqual([
      { value: FREE_TEXT_INPUT_ID, label: 'the purple door' },
    ]);
    close();
  });

  it.each`
    action
    ${'decline'}
    ${'cancel'}
  `(
    'answers a $action elicitation as a cancelled input',
    async ({ action }) => {
      const { agent, mocks, updates, close } = makeAcpV2Harness({
        mock: { inputRequest: optionsRequest() },
        answerElicitation: () => ({ action }),
      });
      await initializeV2(agent, ELICITATION_FORM);
      const sessionId = await newSession(agent);

      await prompt(agent, updates, sessionId);

      expect(requireMock(mocks).inputAnswer).toEqual([{ cancelled: true }]);
      close();
    }
  );

  it('answers an acceptance without a usable reply as a cancelled input', async () => {
    const { agent, mocks, updates, close } = makeAcpV2Harness({
      mock: { inputRequest: optionsRequest() },
      answerElicitation: () => ({
        action: 'accept',
        content: { choice: 'nonexistent' },
      }),
    });
    await initializeV2(agent, ELICITATION_FORM);
    const sessionId = await newSession(agent);

    await prompt(agent, updates, sessionId);

    expect(requireMock(mocks).inputAnswer).toEqual([{ cancelled: true }]);
    close();
  });

  it.each`
    label         | clientCapabilities
    ${'no caps'}  | ${undefined}
    ${'url only'} | ${ELICITATION_URL_ONLY}
  `(
    'cancels a non-tool input request for a $label client',
    async ({ clientCapabilities }) => {
      const {
        agent,
        mocks,
        updates,
        elicitationRequests,
        permissionRequests,
        close,
      } = makeAcpV2Harness({
        mock: { inputRequest: optionsRequest() },
        answerElicitation: () => ({ action: 'accept' }),
      });
      await initializeV2(agent, clientCapabilities);
      const sessionId = await newSession(agent);

      await prompt(agent, updates, sessionId);

      expect(elicitationRequests).toEqual([]);
      expect(permissionRequests).toEqual([]);
      expect(requireMock(mocks).inputAnswer).toEqual([{ cancelled: true }]);
      close();
    }
  );

  it('keeps tool approvals on session/request_permission, not elicitation', async () => {
    const {
      agent,
      mocks,
      updates,
      elicitationRequests,
      permissionRequests,
      close,
    } = makeAcpV2Harness({
      mock: {
        inputRequest: {
          title: 'Approval required',
          toolCallId: 'call-1',
          options: [
            { label: 'Approve', value: ToolSelectionOption.ALLOW },
            { label: 'Deny', value: ToolSelectionOption.DENY },
          ],
        },
      },
      answerElicitation: () => ({
        action: 'accept',
        content: { choice: 'allow' },
      }),
    });
    await initializeV2(agent, ELICITATION_FORM);
    const sessionId = await newSession(agent);

    await prompt(agent, updates, sessionId);

    expect(elicitationRequests).toEqual([]);
    expect(permissionRequests).toEqual([
      {
        sessionId,
        title: 'Approval required',
        subject: { type: 'tool_call', toolCall: { toolCallId: 'call-1' } },
        options: [
          { optionId: 'allow', name: 'Approve', kind: 'allow_once' },
          { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
        ],
      },
    ]);
    expect(requireMock(mocks).inputAnswer).toEqual([{ cancelled: true }]);
    close();
  });

  it('answers a failed elicitation request as a cancelled input', async () => {
    const { agent, mocks, updates, close } = makeAcpV2Harness({
      mock: { inputRequest: optionsRequest() },
      answerElicitation: () => {
        throw new Error('client exploded');
      },
    });
    await initializeV2(agent, ELICITATION_FORM);
    const sessionId = await newSession(agent);

    await prompt(agent, updates, sessionId);

    expect(requireMock(mocks).inputAnswer).toEqual([{ cancelled: true }]);
    close();
  });

  it('cancels a pending permission request with $/cancel_request when the turn is cancelled', async () => {
    const {
      agent,
      mocks,
      updates,
      permissionRequests,
      wire,
      dismissals,
      close,
    } = makeAcpV2Harness({
      mock: {
        inputRequestAtStart: {
          title: 'Approval required',
          toolCallId: 'call-1',
          options: [
            { label: 'Approve', value: ToolSelectionOption.ALLOW },
            { label: 'Deny', value: ToolSelectionOption.DENY },
          ],
        },
      },
      holdPendingRequests: true,
    });
    await initializeV2(agent, ELICITATION_FORM);
    const sessionId = await newSession(agent);

    const turn = agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'hi' }],
    });
    await vi.waitFor(() => expect(permissionRequests).toHaveLength(1));
    await agent.notify('session/cancel', { sessionId });

    await expect(turn).resolves.toMatchObject({
      messageId: expect.any(String),
    });
    await awaitTurnEnd(updates, sessionId);

    expect(cancelRequestsOf(wire)).toEqual([{ requestId: expect.any(Number) }]);
    // The client dismissed the held request because its own request signal
    // aborted — the `$/cancel_request` side effect.
    await vi.waitFor(() => expect(dismissals.permissions).toBe(1));
    expect(requireMock(mocks).inputAnswer).toBeUndefined();
    expect(stateUpdatesOf(updates, sessionId).at(-1)).toEqual({
      sessionUpdate: 'state_update',
      state: 'idle',
      stopReason: 'cancelled',
    });
    close();
  });

  it('cancels a pending elicitation with $/cancel_request when the turn is cancelled', async () => {
    const {
      agent,
      mocks,
      updates,
      elicitationRequests,
      wire,
      dismissals,
      close,
    } = makeAcpV2Harness({
      mock: { inputRequestAtStart: optionsRequest() },
      holdPendingRequests: true,
    });
    await initializeV2(agent, ELICITATION_FORM);
    const sessionId = await newSession(agent);

    const turn = agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'hi' }],
    });
    await vi.waitFor(() => expect(elicitationRequests).toHaveLength(1));
    await agent.notify('session/cancel', { sessionId });

    await expect(turn).resolves.toMatchObject({
      messageId: expect.any(String),
    });
    await awaitTurnEnd(updates, sessionId);

    expect(cancelRequestsOf(wire)).toEqual([{ requestId: expect.any(Number) }]);
    await vi.waitFor(() => expect(dismissals.elicitations).toBe(1));
    expect(requireMock(mocks).inputAnswer).toBeUndefined();
    expect(stateUpdatesOf(updates, sessionId).at(-1)).toEqual({
      sessionUpdate: 'state_update',
      state: 'idle',
      stopReason: 'cancelled',
    });
    close();
  });
});

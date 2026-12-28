import {
  client,
  type ClientContext,
  type PromptResponse,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type UpdateSessionNotification,
} from '@agentclientprotocol/sdk/experimental/v2';
import {
  createSessionId,
  type SessionId,
  ToolSelectionOption,
} from '@eccentric-agent/core';
import { MessageType, type ToolCallMessage } from '@eccentric-agent/utils';
import {
  mockAgent,
  mockAgentInstance,
} from '@eccentric-agent/core/__testutils__/agent-fixtures';
import {
  type MockAgent,
  type MockAgentProps,
  type MockSubagent,
} from '@eccentric-agent/core/__testutils__/mock-agent';
import { describe, expect, it, vi } from 'vitest';
import { AcpV2 } from './acp';
import { connectOverPipe, initializeV2, newSession } from '../__testutils__';

interface Harness {
  agent: ClientContext;
  updates: UpdateSessionNotification[];
  permissionRequests: RequestPermissionRequest[];
  mocks: MockAgent[];
  close: () => void;
}

const CANCELLED_PERMISSION: RequestPermissionResponse = {
  outcome: { outcome: 'cancelled' },
};

function makeHarness(
  configureMock: (props: MockAgentProps) => MockAgentProps = mock => ({
    ...mock,
    script: ['done'],
  }),
  answerPermission: (
    request: RequestPermissionRequest
  ) => RequestPermissionResponse = () => CANCELLED_PERMISSION
): Harness {
  const mocks: MockAgent[] = [];
  const acp = new AcpV2({
    agentFactory: factoryProps => {
      const mock = mockAgent({
        ...factoryProps,
        ...configureMock(factoryProps),
      });
      mocks.push(mock);
      return mockAgentInstance(mock);
    },
  });

  const updates: UpdateSessionNotification[] = [];
  const clientApp = client({ name: 'test-client' });
  clientApp.onNotification('session/update', ctx => {
    updates.push(ctx.params);
  });
  const permissionRequests: RequestPermissionRequest[] = [];
  clientApp.onRequest('session/request_permission', ctx => {
    permissionRequests.push(ctx.params);
    return answerPermission(ctx.params);
  });

  const pipe = connectOverPipe(acp, clientApp);
  return {
    agent: pipe.connection.agent,
    updates,
    permissionRequests,
    mocks,
    close: pipe.close,
  };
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
): Promise<PromptResponse> {
  const response = await agent.request('session/prompt', {
    sessionId,
    prompt: [{ type: 'text', text: 'hi' }],
  });
  await awaitTurnEnd(updates, sessionId);
  return response;
}

function subagentUpdatesOf(
  updates: UpdateSessionNotification[],
  sessionId: SessionId
): Array<
  Extract<
    UpdateSessionNotification['update'],
    { sessionUpdate: 'subagent_update' }
  >
> {
  return updates
    .filter(
      (
        update
      ): update is UpdateSessionNotification & {
        update: Extract<
          UpdateSessionNotification['update'],
          { sessionUpdate: 'subagent_update' }
        >;
      } =>
        update.sessionId === sessionId &&
        update.update.sessionUpdate === 'subagent_update'
    )
    .map(update => update.update);
}

type ToolCallUpdate = Extract<
  UpdateSessionNotification['update'],
  { sessionUpdate: 'tool_call_update' }
>;

function toolUpdatesOf(updates: UpdateSessionNotification[]): ToolCallUpdate[] {
  return updates
    .map(update => update.update)
    .filter(
      (update): update is ToolCallUpdate =>
        update.sessionUpdate === 'tool_call_update'
    );
}

function updatesOnSession(
  updates: UpdateSessionNotification[],
  sessionId: SessionId
): UpdateSessionNotification[] {
  return updates.filter(update => update.sessionId === sessionId);
}

/** A tool-call lifecycle message as core emits it. */
function toolCallMessage(props: {
  id: string;
  content: string;
  loading: boolean;
  failure?: boolean;
  toolCallId?: string;
}): ToolCallMessage {
  return {
    type: MessageType.TOOL_CALL,
    id: props.id,
    toolCallId: props.toolCallId ?? 'read_file',
    content: props.content,
    loading: props.loading,
    failure: props.failure,
  };
}

const CHILD_TOOL_CALL = 'delegate-call-1';

function mockChild(updates: Partial<MockSubagent> = {}): MockSubagent {
  return {
    title: 'Research task',
    goal: 'find the answer',
    ...updates,
  };
}

describe('ACP subagent child sessions (capable client)', () => {
  it('announces the child as running before its first update', async () => {
    const childSessionId = createSessionId();
    const child = mockChild({
      sessionId: childSessionId,
      tools: [
        toolCallMessage({
          id: 'child-call-1',
          content: 'reading file',
          loading: true,
        }),
      ],
    });
    const { agent, updates, close } = makeHarness(mock => ({
      ...mock,
      subagents: [child],
    }));
    await initializeV2(agent);
    const sessionId = await newSession(agent);

    await prompt(agent, updates, sessionId);

    const subagentUpdates = subagentUpdatesOf(updates, sessionId);
    expect(subagentUpdates[0]).toEqual({
      sessionUpdate: 'subagent_update',
      sessionId: childSessionId,
      title: 'Research task',
      description: 'find the answer',
      state: { state: 'running' },
    });
    // The announcement precedes every child update on the connection — the
    // child's own `state_update`s count as child traffic too.
    const firstChildIndex = updates.findIndex(
      update => update.sessionId === childSessionId
    );
    const announceIndex = updates.findIndex(
      update => update.update.sessionUpdate === 'subagent_update'
    );
    expect(announceIndex).toBeGreaterThanOrEqual(0);
    expect(announceIndex).toBeLessThan(firstChildIndex);
    close();
  });

  it('carries child tool calls on the child session id, not the parent', async () => {
    const childSessionId = createSessionId();
    const child = mockChild({
      sessionId: childSessionId,
      tools: [
        toolCallMessage({
          id: 'child-call-1',
          content: 'reading file',
          loading: true,
        }),
        toolCallMessage({
          id: 'child-call-1',
          content: '1 line read',
          loading: false,
        }),
      ],
    });
    const { agent, updates, close } = makeHarness(mock => ({
      ...mock,
      subagents: [child],
    }));
    await initializeV2(agent);
    const sessionId = await newSession(agent);

    await prompt(agent, updates, sessionId);

    const childToolCalls = updatesOnSession(updates, childSessionId)
      .map(update => update.update)
      .filter(
        (update): update is ToolCallUpdate =>
          update.sessionUpdate === 'tool_call_update'
      );
    expect(childToolCalls.map(update => update.toolCallId)).toEqual([
      'child-call-1',
      'child-call-1',
    ]);
    expect(childToolCalls[0]).toMatchObject({
      sessionUpdate: 'tool_call_update',
      name: 'Read file',
      kind: 'read',
      status: 'pending',
    });
    // Nothing but the delegation link touches the parent with child traffic:
    // the parent session carries no child tool call ids.
    const parentToolCallIds = toolUpdatesOf(
      updatesOnSession(updates, sessionId)
    ).map(update => update.toolCallId);
    expect(parentToolCallIds).not.toContain('child-call-1');
    close();
  });

  it('links the delegating tool call to its child sessions and completes it', async () => {
    const child1SessionId = createSessionId();

    const child2SessionId = createSessionId();

    const first = mockChild({ sessionId: child1SessionId, title: 'First' });
    const second = mockChild({ sessionId: child2SessionId, title: 'Second' });
    const { agent, updates, close } = makeHarness(mock => ({
      ...mock,
      subagents: [first, second],
    }));
    await initializeV2(agent);
    const sessionId = await newSession(agent);

    await prompt(agent, updates, sessionId);

    const delegateCalls = toolUpdatesOf(updates).filter(
      update => update.toolCallId === CHILD_TOOL_CALL
    );
    expect(delegateCalls[0]).toMatchObject({
      sessionUpdate: 'tool_call_update',
      name: 'Delegate Task',
      kind: 'think',
      status: 'in_progress',
      content: [{ type: 'session', sessionId: child1SessionId }],
    });
    expect(delegateCalls.at(-1)).toMatchObject({
      sessionUpdate: 'tool_call_update',
      toolCallId: CHILD_TOOL_CALL,
      status: 'completed',
      content: [
        { type: 'session', sessionId: child1SessionId },
        { type: 'session', sessionId: child2SessionId },
      ],
    });
    close();
  });

  it('reports completion as idle with the stop reason, including errors', async () => {
    const child1SessionId = createSessionId();
    const child2SessionId = createSessionId();

    const { agent, updates, close } = makeHarness(mock => ({
      ...mock,
      subagents: [
        mockChild({ sessionId: child1SessionId, title: 'Fine' }),
        mockChild({
          sessionId: child2SessionId,
          title: 'Broken',
          settle: 'error',
        }),
      ],
    }));
    await initializeV2(agent);
    const sessionId = await newSession(agent);

    await prompt(agent, updates, sessionId);

    const subagentUpdates = subagentUpdatesOf(updates, sessionId);
    expect(
      subagentUpdates.filter(update => update.sessionId === child1SessionId)
    ).toEqual([
      expect.objectContaining({
        sessionId: child1SessionId,
        state: { state: 'running' },
      }),
      expect.objectContaining({
        sessionId: child1SessionId,
        state: { state: 'idle', stopReason: 'end_turn' },
      }),
    ]);
    expect(
      subagentUpdates.filter(update => update.sessionId === child2SessionId)
    ).toEqual([
      expect.objectContaining({
        sessionId: child2SessionId,
        state: { state: 'running' },
      }),
      expect.objectContaining({
        sessionId: child2SessionId,
        state: { state: 'idle', stopReason: 'error' },
      }),
    ]);
    close();
  });

  it('reports a cancelled child as idle when the turn is cancelled mid-delegation', async () => {
    const child1SessionId = createSessionId();
    const child = mockChild({
      sessionId: child1SessionId,
      hangsUntilCancel: true,
    });
    const { agent, updates, close } = makeHarness(mock => ({
      ...mock,
      subagents: [child],
    }));
    await initializeV2(agent);
    const sessionId = await newSession(agent);

    const promptResponse = prompt(agent, updates, sessionId);
    await vi.waitFor(() =>
      expect(subagentUpdatesOf(updates, sessionId).length).toBe(1)
    );
    await agent.notify('session/cancel', { sessionId });
    const response = await promptResponse;

    expect(response.messageId).toBeTruthy();
    // The terminal update lands after the turn has finished unwinding.
    await vi.waitFor(() =>
      expect(subagentUpdatesOf(updates, sessionId)).toEqual([
        expect.objectContaining({
          sessionId: child1SessionId,
          state: { state: 'running' },
        }),
        expect.objectContaining({
          sessionId: child1SessionId,
          state: { state: 'idle', stopReason: 'cancelled' },
        }),
      ])
    );
    await vi.waitFor(() =>
      expect(stateUpdatesOf(updates, child1SessionId)).toEqual([
        { sessionUpdate: 'state_update', state: 'running' },
        {
          sessionUpdate: 'state_update',
          state: 'idle',
          stopReason: 'cancelled',
        },
      ])
    );
    close();
  });

  it('sends child text and thoughts between lifecycle state updates on the child session', async () => {
    const childSessionId = createSessionId();
    const child = mockChild({
      sessionId: childSessionId,
      reasoning: [
        { id: 'r1', content: 'pondering' },
        { id: 'r1', content: 'pondering deeply' },
      ],
      text: ['Found', ' it'],
    });
    const { agent, updates, close } = makeHarness(mock => ({
      ...mock,
      script: [],
      subagents: [child],
    }));
    await initializeV2(agent);
    const sessionId = await newSession(agent);

    await prompt(agent, updates, sessionId);

    expect(
      updatesOnSession(updates, childSessionId).map(update => update.update)
    ).toEqual([
      { sessionUpdate: 'state_update', state: 'running' },
      {
        sessionUpdate: 'agent_thought_chunk',
        messageId: 'r1',
        content: { type: 'text', text: 'pondering' },
      },
      {
        sessionUpdate: 'agent_thought_chunk',
        messageId: 'r1',
        content: { type: 'text', text: ' deeply' },
      },
      {
        sessionUpdate: 'agent_message_chunk',
        messageId: expect.any(String),
        content: { type: 'text', text: 'Found' },
      },
      {
        sessionUpdate: 'agent_message_chunk',
        messageId: expect.any(String),
        content: { type: 'text', text: ' it' },
      },
      {
        sessionUpdate: 'state_update',
        state: 'idle',
        stopReason: 'end_turn',
      },
    ]);
    close();
  });

  it.each`
    settle        | stopReason
    ${'end_turn'} | ${'end_turn'}
    ${'error'}    | ${'error'}
  `(
    'ends the child session with an idle $stopReason state update on the child id',
    async ({ settle, stopReason }) => {
      const childSessionId = createSessionId();
      const child = mockChild({ sessionId: childSessionId, settle });
      const { agent, updates, close } = makeHarness(mock => ({
        ...mock,
        script: [],
        subagents: [child],
      }));
      await initializeV2(agent);
      const sessionId = await newSession(agent);

      await prompt(agent, updates, sessionId);

      expect(stateUpdatesOf(updates, childSessionId)).toEqual([
        { sessionUpdate: 'state_update', state: 'running' },
        { sessionUpdate: 'state_update', state: 'idle', stopReason },
      ]);
      close();
    }
  );

  it('routes a child permission request to the child session and relays the answer', async () => {
    const childSessionId = createSessionId();
    const child = mockChild({
      sessionId: childSessionId,
      request: {
        title: 'Approval required',
        toolCallId: 'child-call-1',
        options: [
          { label: 'Approve', value: ToolSelectionOption.ALLOW },
          { label: 'Deny', value: ToolSelectionOption.DENY },
        ],
      },
    });
    const { agent, updates, permissionRequests, close } = makeHarness(
      mock => ({ ...mock, subagents: [child] }),
      () => ({ outcome: { outcome: 'selected', optionId: 'allow' } })
    );
    await initializeV2(agent);
    const sessionId = await newSession(agent);

    await prompt(agent, updates, sessionId);

    expect(permissionRequests).toHaveLength(1);
    expect(permissionRequests[0]?.sessionId).toBe(childSessionId);
    expect(permissionRequests[0]?.subject).toEqual({
      type: 'tool_call',
      toolCall: { toolCallId: 'child-call-1' },
    });
    // The same client answered the child's request; core received the choice.
    expect(child.answers).toEqual([
      { label: 'Approve', value: ToolSelectionOption.ALLOW },
    ]);
    // The request was delivered on an announced child session.
    expect(
      subagentUpdatesOf(updates, sessionId).some(
        update => update.sessionId === childSessionId
      )
    ).toBe(true);
    close();
  });

  it('keeps two parallel children independent, with no leaking into the parent', async () => {
    const child1SessionId = createSessionId();
    const child2SessionId = createSessionId();

    const first = mockChild({
      sessionId: child1SessionId,
      title: 'First',
      toolCallId: 'delegate-call-1',
      tools: [
        toolCallMessage({
          id: 'call-a',
          content: 'first working',
          loading: true,
        }),
      ],
    });
    const second = mockChild({
      sessionId: child2SessionId,
      title: 'Second',
      toolCallId: 'delegate-call-2',
      tools: [
        toolCallMessage({
          id: 'call-b',
          content: 'second working',
          loading: true,
        }),
      ],
    });
    const { agent, updates, close } = makeHarness(mock => ({
      ...mock,
      script: ['done'],
      subagents: [first, second],
    }));
    await initializeV2(agent);
    const sessionId = await newSession(agent);
    updates.length = 0;

    await prompt(agent, updates, sessionId);

    const callA = toolUpdatesOf(updates).filter(
      update => update.toolCallId === 'call-a'
    );
    const callB = toolUpdatesOf(updates).filter(
      update => update.toolCallId === 'call-b'
    );
    expect(callA).toHaveLength(1);
    expect(callB).toHaveLength(1);
    const sessionOf = (toolCallId: string): string | undefined =>
      updates.find(
        notification =>
          'toolCallId' in notification.update &&
          notification.update.toolCallId === toolCallId
      )?.sessionId;
    expect(sessionOf('call-a')).toBe(child1SessionId);
    expect(sessionOf('call-b')).toBe(child2SessionId);
    // Neither child's tool call nor its content leaks into the parent; the
    // parent carries only the turn lifecycle and its own text.
    const parentUpdates = updatesOnSession(updates, sessionId).map(
      update => update.update
    );
    expect(
      parentUpdates
        .filter(
          update =>
            update.sessionUpdate !== 'subagent_update' &&
            update.sessionUpdate !== 'tool_call_update'
        )
        .map(update => update.sessionUpdate)
    ).toEqual([
      'state_update',
      'user_message',
      'agent_message_chunk',
      'state_update',
    ]);
    close();
  });
});

describe('client requests addressed to a child session', () => {
  it('rejects a prompt naming a child session with invalid params', async () => {
    const childSessionId = createSessionId();
    const { agent, updates, close } = makeHarness(mock => ({
      ...mock,
      subagents: [mockChild({ sessionId: childSessionId })],
    }));
    await initializeV2(agent);
    const sessionId = await newSession(agent);
    await prompt(agent, updates, sessionId);

    await expect(
      agent.request('session/prompt', {
        sessionId: childSessionId,
        prompt: [{ type: 'text', text: 'hi' }],
      })
    ).rejects.toMatchObject({ code: -32602 });
    close();
  });

  it('rejects a config-option change naming a child session with invalid params', async () => {
    const childSessionId = createSessionId();
    const { agent, updates, close } = makeHarness(mock => ({
      ...mock,
      subagents: [mockChild({ sessionId: childSessionId })],
    }));
    await initializeV2(agent);
    const sessionId = await newSession(agent);
    await prompt(agent, updates, sessionId);

    await expect(
      agent.request('session/set_config_option', {
        sessionId: childSessionId,
        configId: 'auto_approve',
        type: 'boolean',
        value: true,
      })
    ).rejects.toMatchObject({ code: -32602 });
    close();
  });

  it('ignores a cancel naming a child session and keeps the parent working', async () => {
    const childSessionId = createSessionId();
    const { agent, updates, close } = makeHarness(mock => ({
      ...mock,
      subagents: [mockChild({ sessionId: childSessionId })],
    }));
    await initializeV2(agent);
    const sessionId = await newSession(agent);
    await prompt(agent, updates, sessionId);

    await agent.notify('session/cancel', { sessionId: childSessionId });
    const response = await prompt(agent, updates, sessionId);

    expect(response.messageId).toBeTruthy();
    close();
  });
});

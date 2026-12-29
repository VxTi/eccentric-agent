import {
  client,
  type ClientContext,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type UpdateSessionNotification,
} from '@agentclientprotocol/sdk/experimental/v2';
import {
  emitEvent,
  EventName,
  type SessionId,
  ToolSelectionOption,
} from '@eccentric-agent/core';
import {
  mockAgent,
  mockAgentInstance,
} from '@eccentric-agent/core/__testutils__/agent-fixtures';
import {
  type MockAgent,
  type MockAgentProps,
} from '@eccentric-agent/core/__testutils__/mock-agent';
import { type Message, MessageType } from '@eccentric-agent/utils';
import { hasArrayLengthAtLeast } from '@vxti/typed';
import { describe, expect, it, vi } from 'vitest';
import { AcpV2 } from './acp';
import { connectOverPipe, initializeV2, newSession } from '../__testutils__';

interface Harness {
  acp: AcpV2;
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
  /** Per-session mock configuration, in `session/new` order. */
  configs: MockAgentProps[],
  answerPermission: (
    request: RequestPermissionRequest
  ) => RequestPermissionResponse | Promise<RequestPermissionResponse> = () =>
    CANCELLED_PERMISSION
): Harness {
  const mocks: MockAgent[] = [];
  const acp = new AcpV2({
    agentFactory: factoryProps => {
      const mock = mockAgent({
        ...factoryProps,
        ...configs[mocks.length],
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
    acp,
    agent: pipe.connection.agent,
    updates,
    permissionRequests,
    mocks,
    close: pipe.close,
  };
}

function toolUpdatesOf(updates: UpdateSessionNotification[]) {
  return updates
    .map(update => update.update)
    .filter(
      (update): update is Extract<typeof update, { toolCallId: string }> =>
        'toolCallId' in update
    );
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

/** A tool-call lifecycle message as core emits it on the global bus. */
function toolCallMessage(props: {
  id: string;
  content: string;
  loading: boolean;
  failure?: boolean;
  toolCallId?: string;
}): Message {
  return {
    type: MessageType.TOOL_CALL,
    id: props.id,
    toolCallId: props.toolCallId ?? 'read_file',
    content: props.content,
    loading: props.loading,
    failure: props.failure,
  };
}

function approvalRequest(
  toolCallId: string
): NonNullable<MockAgentProps['inputRequest']> {
  return {
    title: 'Approval required',
    toolCallId,
    options: [
      { label: 'Approve', value: ToolSelectionOption.ALLOW },
      { label: 'Always approve', value: ToolSelectionOption.ALWAYS_ALLOW },
      { label: 'Deny', value: ToolSelectionOption.DENY },
    ],
  };
}

describe('ACP multi-session routing', () => {
  it('routes tool-call updates to the session that emitted them when two turns run concurrently', async () => {
    const { agent, updates, mocks, close } = makeHarness([
      { hold: true },
      { hold: true },
    ]);
    await initializeV2(agent);
    const sessionIdA = await newSession(agent);
    const sessionIdB = await newSession(agent);
    expect.assert(hasArrayLengthAtLeast(mocks, 2));
    const [mockA, mockB] = mocks;

    const turnA = agent.request('session/prompt', {
      sessionId: sessionIdA,
      prompt: [{ type: 'text', text: 'hi' }],
    });
    const turnB = agent.request('session/prompt', {
      sessionId: sessionIdB,
      prompt: [{ type: 'text', text: 'hi' }],
    });
    await vi.waitFor(() => expect(mockA.streaming).toBe(true));
    await vi.waitFor(() => expect(mockB.streaming).toBe(true));

    // Tool channels emit on the process-wide bus while both turns listen.
    emitEvent(
      EventName.AGENT_MESSAGE,
      mockA.sessionId,
      toolCallMessage({ id: 'call-a', content: 'A tool', loading: true })
    );
    emitEvent(
      EventName.AGENT_MESSAGE,
      mockB.sessionId,
      toolCallMessage({ id: 'call-b', content: 'B tool', loading: true })
    );

    mockA.release();
    mockB.release();
    await Promise.all([turnA, turnB]);
    await awaitTurnEnd(updates, sessionIdA);
    await awaitTurnEnd(updates, sessionIdB);

    const updatesA = updates.filter(update => update.sessionId === sessionIdA);
    const updatesB = updates.filter(update => update.sessionId === sessionIdB);
    expect(toolUpdatesOf(updatesA).map(update => update.toolCallId)).toEqual([
      'call-a',
    ]);
    expect(toolUpdatesOf(updatesB).map(update => update.toolCallId)).toEqual([
      'call-b',
    ]);
    close();
  });

  it('does not abort session B tool channel when session A is cancelled', async () => {
    let releaseBPermission!: (response: RequestPermissionResponse) => void;
    const { agent, updates, permissionRequests, mocks, close } = makeHarness(
      [
        { hold: true },
        {
          inputRequest: approvalRequest('call-b'),
        },
      ],
      () =>
        new Promise<RequestPermissionResponse>(resolve => {
          releaseBPermission = resolve;
        })
    );
    await initializeV2(agent);
    const sessionIdA = await newSession(agent);
    const sessionIdB = await newSession(agent);
    const mockB = mocks[1]!;

    const turnA = agent.request('session/prompt', {
      sessionId: sessionIdA,
      prompt: [{ type: 'text', text: 'hi' }],
    });
    const turnB = agent.request('session/prompt', {
      sessionId: sessionIdB,
      prompt: [{ type: 'text', text: 'hi' }],
    });
    await vi.waitFor(() => expect(mockB.streaming).toBe(true));
    await vi.waitFor(() =>
      expect(
        permissionRequests.some(request => request.sessionId === sessionIdB)
      ).toBe(true)
    );

    await agent.notify('session/cancel', { sessionId: sessionIdA });

    // B's pending permission is still answerable after A's cancel.
    releaseBPermission({ outcome: { outcome: 'selected', optionId: 'allow' } });

    expect((await turnA).messageId).toBeTruthy();
    expect((await turnB).messageId).toBeTruthy();
    await awaitTurnEnd(updates, sessionIdB);
    expect(mockB.inputAnswer).toEqual([
      { label: 'Approve', value: ToolSelectionOption.ALLOW },
    ]);
    const updatesB = updates.filter(update => update.sessionId === sessionIdB);
    expect(toolUpdatesOf(updatesB).map(update => update.toolCallId)).toContain(
      'call-b'
    );
    close();
  });
});

import {
  client,
  type AnyMessage,
  type ClientApp,
  type ClientContext,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type UpdateSessionNotification,
} from '@agentclientprotocol/sdk/experimental/v2';
import {
  type AgentInstance,
  emitEvent,
  EventName,
  ToolSelectionOption,
} from '@eccentric-agent/core';
import {
  MockAgent,
  type MockAgentProps,
} from '@eccentric-agent/core/__testutils__/mock-agent';
import { type Message, MessageType } from '@eccentric-agent/utils';
import { describe, expect, it, vi } from 'vitest';
import { AcpV2 } from './acp';

const TEST_CWD = '/tmp/acp-test-cwd';

interface Harness {
  acp: AcpV2;
  agent: ClientContext;
  updates: UpdateSessionNotification[];
  permissionRequests: RequestPermissionRequest[];
  mocks: MockAgent[];
  close: () => void;
}

// Manually pumped pipe instead of two TransformStreams: a TransformStream
// side stays open when the peer connection closes, so a dropped client could
// never be simulated. Ending the agent's incoming stream is what a real
// transport does when the client disconnects.
function connectOverPipe(
  acp: AcpV2,
  clientApp: ClientApp
): { agent: ClientContext; close: () => void } {
  let agentInputController!: ReadableStreamDefaultController<AnyMessage>;
  const agentInput = new ReadableStream<AnyMessage>({
    start: controller => {
      agentInputController = controller;
    },
  });
  const clientInput = new TransformStream<AnyMessage, AnyMessage>();
  const clientInputWriter = clientInput.writable.getWriter();
  const agentOutput = new WritableStream<AnyMessage>({
    write: chunk => clientInputWriter.write(chunk),
  });
  const clientOutput = new WritableStream<AnyMessage>({
    write: chunk => agentInputController.enqueue(chunk),
  });
  acp.connect({ writable: agentOutput, readable: agentInput });
  const connection = clientApp.connect({
    writable: clientOutput,
    readable: clientInput.readable,
  });
  return {
    agent: connection.agent,
    close: () => {
      try {
        agentInputController.close();
      } catch {
        // The agent may already have torn this pipe down.
      }
    },
  };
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
      const mock = new MockAgent({
        ...factoryProps,
        ...configs[mocks.length],
      });
      mocks.push(mock);
      return { agent: mock, session: mock.session } as unknown as AgentInstance;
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
    agent: pipe.agent,
    updates,
    permissionRequests,
    mocks,
    close: pipe.close,
  };
}

async function initialize(agent: ClientContext): Promise<void> {
  await agent.request('initialize', {
    protocolVersion: 2,
    info: { name: 'test-client', version: '1.0.0' },
  });
}

async function newSession(agent: ClientContext): Promise<string> {
  const response = await agent.request('session/new', {
    cwd: TEST_CWD,
    mcpServers: [],
  });
  return response.sessionId;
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
  sessionId: string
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
  sessionId: string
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
    await initialize(agent);
    const sessionIdA = await newSession(agent);
    const sessionIdB = await newSession(agent);
    const mockA = mocks[0]!;
    const mockB = mocks[1]!;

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
    await initialize(agent);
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

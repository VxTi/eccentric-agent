import {
  client,
  type AnyMessage,
  type CancelRequestNotification,
  type ClientApp,
  type ClientContext,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionConfigOption,
  type UpdateSessionNotification,
} from '@agentclientprotocol/sdk/experimental/v2';
import {
  type Agent,
  ReasoningEffort,
  ToolSelectionOption,
} from '@eccentric-agent/core';
import {
  FakeAgent,
  type FakeAgentProps,
} from '@eccentric-agent/core/__testutils__/fake-agent';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AcpV2 } from './acp';
import {
  teardownApplicationLogFixture,
  useApplicationLogFixture,
} from '../__testutils__';

vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const { fakeNodeFsModule } =
    await import('@eccentric-agent/utils/__testutils__/fake-fs');
  return fakeNodeFsModule(actual);
});

const TEST_CWD = '/tmp/acp-test-cwd';
const OTHER_CWD = '/tmp/acp-other-cwd';

beforeEach(useApplicationLogFixture);
afterEach(teardownApplicationLogFixture);

interface Harness {
  acp: AcpV2;
  agent: ClientContext;
  updates: UpdateSessionNotification[];
  /** Raw agent→client messages, so tests can observe notifications the SDK
   *  client consumes internally (such as `$/cancel_request`). */
  wire: AnyMessage[];
  fakes: FakeAgent[];
  props: Array<{ cwd: string; signal: AbortSignal }>;
  close: () => void;
}

/** The `$/cancel_request` notifications on the wire, in order. */
function cancelRequestsOf(wire: AnyMessage[]): CancelRequestNotification[] {
  return wire
    .filter(
      (message): message is AnyMessage & { method: string; params: unknown } =>
        'method' in message && message.method === '$/cancel_request'
    )
    .map(message => message.params as CancelRequestNotification);
}

// Manually pumped pipe instead of two TransformStreams: a TransformStream
// side stays open when the peer connection closes, so a dropped client could
// never be simulated. Ending the agent's incoming stream is what a real
// transport does when the client disconnects.
function connectOverPipe(
  acp: AcpV2,
  clientApp: ClientApp,
  onAgentMessage?: (message: AnyMessage) => void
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
    write: chunk => {
      onAgentMessage?.(chunk);
      return clientInputWriter.write(chunk);
    },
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

/** Resolves once the client-side request signal aborts — the SDK aborts it
 *  when the agent cancels the request with `$/cancel_request`. */
function holdUntilCancelled(signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    if (signal.aborted) {
      resolve();
      return;
    }
    signal.addEventListener('abort', () => resolve(), { once: true });
  });
}

function makeHarness(
  configureFake: (props: FakeAgentProps) => FakeAgentProps = fake => ({
    ...fake,
  }),
  holdPendingRequests = false
): Harness {
  const fakes: FakeAgent[] = [];
  const props: Array<{ cwd: string; signal: AbortSignal }> = [];
  const acp = new AcpV2({
    agentFactory: factoryProps => {
      const fake = new FakeAgent(configureFake(factoryProps));
      fakes.push(fake);
      props.push({ cwd: factoryProps.cwd, signal: factoryProps.signal });
      return fake as unknown as Agent;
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
    if (holdPendingRequests) {
      return holdUntilCancelled(ctx.signal).then(() => CANCELLED_PERMISSION);
    }
    return CANCELLED_PERMISSION;
  });

  // Every raw agent→client message, so the tests can observe notifications
  // the SDK client consumes internally (such as `$/cancel_request`).
  const wire: AnyMessage[] = [];
  const pipe = connectOverPipe(acp, clientApp, message => wire.push(message));

  return {
    acp,
    agent: pipe.agent,
    updates,
    wire,
    fakes,
    props,
    close: pipe.close,
  };
}

async function initialize(agent: ClientContext): Promise<void> {
  await agent.request('initialize', {
    protocolVersion: 2,
    info: { name: 'test-client', version: '1.0.0' },
  });
}

async function newSession(
  agent: ClientContext,
  cwd: string = TEST_CWD
): Promise<string> {
  const response = await agent.request('session/new', {
    cwd,
    mcpServers: [],
  });
  return response.sessionId;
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

type ReplayCompleteUpdate = Extract<
  UpdateSessionNotification['update'],
  { sessionUpdate: 'replay_complete' }
>;

function replayCompleteUpdatesOf(
  updates: UpdateSessionNotification[],
  sessionId: string
): ReplayCompleteUpdate[] {
  return updates
    .filter(update => update.sessionId === sessionId)
    .map(update => update.update)
    .filter(
      (update): update is ReplayCompleteUpdate =>
        update.sessionUpdate === 'replay_complete'
    );
}

function conversationUpdatesOf(
  updates: UpdateSessionNotification[],
  sessionId: string
): UpdateSessionNotification[] {
  return updates.filter(
    update =>
      update.sessionId === sessionId &&
      (update.update.sessionUpdate === 'agent_message_chunk' ||
        update.update.sessionUpdate === 'agent_message' ||
        update.update.sessionUpdate === 'user_message')
  );
}

type SubagentUpdateUpdate = Extract<
  UpdateSessionNotification['update'],
  { sessionUpdate: 'subagent_update' }
>;

function subagentUpdatesOf(
  updates: UpdateSessionNotification[],
  sessionId: string
): SubagentUpdateUpdate[] {
  return updates
    .filter(update => update.sessionId === sessionId)
    .map(update => update.update)
    .filter(
      (update): update is SubagentUpdateUpdate =>
        update.sessionUpdate === 'subagent_update'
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

function approvalRequest(
  toolCallId: string
): NonNullable<FakeAgentProps['inputRequest']> {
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

function requireFake(fakes: FakeAgent[]): FakeAgent {
  const fake = fakes[0];
  if (!fake) throw new Error('fake agent was not created');
  return fake;
}

function configOptionOf(
  options: SessionConfigOption[],
  configId: string
): SessionConfigOption | undefined {
  return options.find(option => option.configId === configId);
}

describe('ACP.session/list', () => {
  it('lists the sessions this process holds with their cwd', async () => {
    const { agent, close } = makeHarness();
    await initialize(agent);
    const sessionId = await newSession(agent);

    const response = await agent.request('session/list', {});

    expect(response.sessions).toEqual([{ sessionId, cwd: TEST_CWD }]);
    close();
  });

  it('keeps a session in another cwd out of a filtered list', async () => {
    const { agent, close } = makeHarness();
    await initialize(agent);
    await newSession(agent, TEST_CWD);
    await newSession(agent, OTHER_CWD);

    const response = await agent.request('session/list', { cwd: TEST_CWD });

    expect(response.sessions).toHaveLength(1);
    expect(response.sessions[0]?.cwd).toBe(TEST_CWD);
    close();
  });

  it('lists no sessions after the connection dropped and a client reconnects', async () => {
    const { acp, agent, props, close } = makeHarness();
    await initialize(agent);
    await newSession(agent);
    close();
    await vi.waitFor(() => expect(props[0]?.signal.aborted).toBe(true));

    // Sessions from a prior connection (or process run) are never
    // restorable, so the reconnecting client is served an empty list.
    const reconnect = connectOverPipe(acp, client({ name: 'test-client' }));
    await initialize(reconnect.agent);
    const response = await reconnect.agent.request('session/list', {});

    expect(response.sessions).toEqual([]);
    reconnect.close();
  });
});

describe('ACP.session/close', () => {
  it('closes an idle session and stops serving it', async () => {
    const { agent, close } = makeHarness();
    await initialize(agent);
    const sessionId = await newSession(agent);

    await agent.request('session/close', { sessionId });

    await expect(
      agent.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: 'hi' }],
      })
    ).rejects.toMatchObject({ code: -32002 });
    close();
  });

  it('succeeds when closing a session this process does not hold', async () => {
    const { agent, close } = makeHarness();
    await initialize(agent);

    await expect(
      agent.request('session/close', { sessionId: 'missing-session' })
    ).resolves.toBeDefined();
    close();
  });

  it('cancels an active turn, reports its final idle, and tears the session down', async () => {
    const { agent, updates, fakes, close } = makeHarness(fake => ({
      ...fake,
      hold: true,
    }));
    await initialize(agent);
    const sessionId = await newSession(agent);
    const fake = requireFake(fakes);

    const turn = agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'hi' }],
    });
    await vi.waitFor(() => expect(fake.streaming).toBe(true));

    await agent.request('session/close', { sessionId });

    expect((await turn).messageId).toBeTruthy();
    expect(stateUpdatesOf(updates, sessionId).at(-1)).toEqual(
      expect.objectContaining({ state: 'idle', stopReason: 'cancelled' })
    );
    await expect(
      agent.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: 'again' }],
      })
    ).rejects.toMatchObject({ code: -32002 });
    close();
  });

  it('cancels a pending permission request with $/cancel_request when closing', async () => {
    const { agent, updates, wire, close } = makeHarness(
      fake => ({
        ...fake,
        inputRequestAtStart: approvalRequest('call-1'),
      }),
      // The permission stays pending until the close cancels it.
      true
    );
    await initialize(agent);
    const sessionId = await newSession(agent);

    const turn = agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'hi' }],
    });
    await vi.waitFor(() =>
      expect(
        stateUpdatesOf(updates, sessionId).some(
          update => update.state === 'requires_action'
        )
      ).toBe(true)
    );

    await agent.request('session/close', { sessionId });

    await expect(turn).resolves.toMatchObject({
      messageId: expect.any(String),
    });
    await vi.waitFor(() => expect(cancelRequestsOf(wire)).toHaveLength(1));
    close();
  });

  it('answers a queued prompt with -32800 when the session closes', async () => {
    const { agent, fakes, close } = makeHarness(fake => ({
      ...fake,
      hold: true,
    }));
    await initialize(agent);
    const sessionId = await newSession(agent);
    const fake = requireFake(fakes);

    const first = agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'first' }],
    });
    await vi.waitFor(() => expect(fake.streaming).toBe(true));
    const second = agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'second' }],
    });
    // The outcomes are awaited only after the close, but their handlers attach
    // now: the `-32800` response can arrive while the close is still pending.
    const firstSettled = expect(first).resolves.toMatchObject({
      messageId: expect.any(String),
    });
    const secondCancelled = expect(second).rejects.toMatchObject({
      code: -32800,
    });

    await agent.request('session/close', { sessionId });

    await firstSettled;
    await secondCancelled;
    close();
  });

  it('forgets the closed session’s child sessions', async () => {
    const { agent, updates, close } = makeHarness(fake => ({
      ...fake,
      subagents: [
        {
          title: 'Researcher',
          goal: 'research the thing',
        },
      ],
    }));
    await initialize(agent);
    const sessionId = await newSession(agent);
    const turn = agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'delegate' }],
    });
    await awaitTurnEnd(updates, sessionId);
    await turn;
    const childSessionId = subagentUpdatesOf(updates, sessionId)[0]!.sessionId;
    await expect(
      agent.request('session/prompt', {
        sessionId: childSessionId,
        prompt: [{ type: 'text', text: 'hi' }],
      })
    ).rejects.toMatchObject({ code: -32602 });

    await agent.request('session/close', { sessionId });

    await expect(
      agent.request('session/prompt', {
        sessionId: childSessionId,
        prompt: [{ type: 'text', text: 'hi' }],
      })
    ).rejects.toMatchObject({ code: -32002 });
    close();
  });
});

describe('ACP.session/resume', () => {
  it('resumes a held session with its current config options and commands after a state snapshot', async () => {
    const { agent, updates, close } = makeHarness();
    await initialize(agent);
    const sessionId = await newSession(agent);
    await agent.request('session/set_config_option', {
      sessionId,
      configId: 'reasoning_effort',
      type: 'id',
      value: ReasoningEffort.HIGH,
    });

    const resume = agent.request('session/resume', {
      sessionId,
      cwd: TEST_CWD,
    });
    // The snapshot precedes the response: the handler sends it before it
    // returns, so it is already recorded while the request is in flight.
    await vi.waitFor(() =>
      expect(stateUpdatesOf(updates, sessionId).length).toBeGreaterThan(0)
    );
    const response = await resume;

    expect(stateUpdatesOf(updates, sessionId).at(-1)?.state).toBe('idle');
    expect(
      configOptionOf(response.configOptions ?? [], 'reasoning_effort')
        ?.currentValue
    ).toBe(ReasoningEffort.HIGH);
    expect(response.availableCommands?.length).toBeGreaterThan(0);
    close();
  });

  it('reports running on resume while foreground work is active', async () => {
    const { agent, updates, fakes, close } = makeHarness(fake => ({
      ...fake,
      hold: true,
    }));
    await initialize(agent);
    const sessionId = await newSession(agent);
    const fake = requireFake(fakes);
    const turn = agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'hi' }],
    });
    await vi.waitFor(() => expect(fake.streaming).toBe(true));

    const response = await agent.request('session/resume', {
      sessionId,
      cwd: TEST_CWD,
    });

    expect(stateUpdatesOf(updates, sessionId).at(-1)?.state).toBe('running');
    fake.release();
    await turn;
    close();
    void response;
  });

  it('rejects a session this process does not hold with -32002 and its id', async () => {
    const { agent, close } = makeHarness();
    await initialize(agent);

    await expect(
      agent.request('session/resume', {
        sessionId: 'missing-session',
        cwd: TEST_CWD,
      })
    ).rejects.toMatchObject({
      code: -32002,
      data: { sessionId: 'missing-session' },
    });
    close();
  });

  it.each`
    cursorType
    ${'end'}
    ${'_custom'}
  `(
    'rejects an unsupported $cursorType replay cursor with -32602 and sends no snapshot',
    async ({ cursorType }) => {
      const { agent, updates, close } = makeHarness();
      await initialize(agent);
      const sessionId = await newSession(agent);

      await expect(
        agent.request('session/resume', {
          sessionId,
          cwd: TEST_CWD,
          replayFrom: { type: cursorType },
        })
      ).rejects.toMatchObject({ code: -32602 });

      expect(stateUpdatesOf(updates, sessionId)).toEqual([]);
      close();
    }
  );

  it('resumes with a start cursor without replaying history and without replay_complete', async () => {
    const { agent, updates, close } = makeHarness();
    await initialize(agent);
    const sessionId = await newSession(agent);
    const turn = agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'hi' }],
    });
    await awaitTurnEnd(updates, sessionId);
    await turn;
    const conversationBefore = conversationUpdatesOf(updates, sessionId).length;
    const statesBefore = stateUpdatesOf(updates, sessionId).length;

    const response = await agent.request('session/resume', {
      sessionId,
      cwd: TEST_CWD,
      replayFrom: { type: 'start' },
    });

    expect(response.configOptions?.length).toBeGreaterThan(0);
    // No history was replayed: the turn's traffic is not re-sent and no
    // `replay_complete` marks a replay that never happened — only the
    // current state snapshot follows the request.
    expect(conversationUpdatesOf(updates, sessionId)).toHaveLength(
      conversationBefore
    );
    expect(replayCompleteUpdatesOf(updates, sessionId)).toEqual([]);
    expect(stateUpdatesOf(updates, sessionId)).toHaveLength(statesBefore + 1);
    expect(stateUpdatesOf(updates, sessionId).at(-1)?.state).toBe('idle');
    close();
  });
});

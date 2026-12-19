import {
  client,
  type AnyMessage,
  type ClientApp,
  type ClientContext,
  type RequestPermissionResponse,
  type UpdateSessionNotification,
} from '@agentclientprotocol/sdk/experimental/v2';
import { type Agent, ToolSelectionOption } from '@eccentric-agent/core';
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

const TEST_CWD = '/tmp/acp-prompt-lifecycle-test-cwd';

beforeEach(useApplicationLogFixture);
afterEach(teardownApplicationLogFixture);

interface Harness {
  acp: AcpV2;
  agent: ClientContext;
  updates: UpdateSessionNotification[];
  fakes: FakeAgent[];
  elicitationRequests: unknown[];
  permissionRequests: unknown[];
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

function makeHarness(
  configureFake: (fake: FakeAgentProps) => FakeAgentProps = fake => ({
    ...fake,
    script: ['Hello', ', ', 'world'],
  })
): Harness {
  const fakes: FakeAgent[] = [];
  const acp = new AcpV2({
    agentFactory: factoryProps => {
      const fake = new FakeAgent(configureFake(factoryProps));
      fakes.push(fake);
      return fake as unknown as Agent;
    },
  });

  const updates: UpdateSessionNotification[] = [];
  const clientApp = client({ name: 'test-client' });
  clientApp.onNotification('session/update', ctx => {
    updates.push(ctx.params);
  });
  const elicitationRequests: unknown[] = [];
  clientApp.onRequest('elicitation/create', ctx => {
    elicitationRequests.push(ctx.params);
    return { action: 'cancel' };
  });
  const permissionRequests: unknown[] = [];
  const cancelledPermission: RequestPermissionResponse = {
    outcome: { outcome: 'cancelled' },
  };
  clientApp.onRequest('session/request_permission', ctx => {
    permissionRequests.push(ctx.params);
    return cancelledPermission;
  });

  const pipe = connectOverPipe(acp, clientApp);
  return {
    acp,
    agent: pipe.agent,
    updates,
    fakes,
    elicitationRequests,
    permissionRequests,
    close: pipe.close,
  };
}

async function initialize(
  agent: ClientContext,
  clientCapabilities?: Record<string, unknown>
): Promise<void> {
  await agent.request('initialize', {
    protocolVersion: 2,
    info: { name: 'test-client', version: '1.0.0' },
    ...(clientCapabilities ? { capabilities: clientCapabilities } : {}),
  });
}

async function newSession(agent: ClientContext): Promise<string> {
  const response = await agent.request('session/new', {
    cwd: TEST_CWD,
    mcpServers: [],
  });
  return response.sessionId;
}

function requireFake(fakes: FakeAgent[]): FakeAgent {
  const fake = fakes[0];
  if (!fake) throw new Error('fake agent was not created');
  return fake;
}

type StateUpdateUpdate = Extract<
  UpdateSessionNotification['update'],
  { sessionUpdate: 'state_update' }
>;

type UserMessageUpdate = Extract<
  UpdateSessionNotification['update'],
  { sessionUpdate: 'user_message' }
>;

type UserMessageChunkUpdate = Extract<
  UpdateSessionNotification['update'],
  { sessionUpdate: 'user_message_chunk' }
>;

// The v2 union keeps unknown future variants with index signatures, which
// defeats narrowing on the discriminants; these predicates name the variants
// the agent actually sends.
function stateUpdatesOf(
  updates: UpdateSessionNotification[]
): StateUpdateUpdate[] {
  return updates
    .map(update => update.update)
    .filter(
      (update): update is StateUpdateUpdate =>
        update.sessionUpdate === 'state_update'
    );
}

function userMessagesOf(
  updates: UpdateSessionNotification[]
): UserMessageUpdate[] {
  return updates
    .map(update => update.update)
    .filter(
      (update): update is UserMessageUpdate =>
        update.sessionUpdate === 'user_message'
    );
}

function userMessageChunksOf(
  updates: UpdateSessionNotification[]
): UserMessageChunkUpdate[] {
  return updates
    .map(update => update.update)
    .filter(
      (update): update is UserMessageChunkUpdate =>
        update.sessionUpdate === 'user_message_chunk'
    );
}

/** The insertion ack resolves before the turn finishes: the turn's last
 *  update is its final `idle` snapshot, so waiting for it makes assertions
 *  about post-ack traffic deterministic. */
async function awaitTurnEnd(
  updates: UpdateSessionNotification[],
  sessionId: string
): Promise<void> {
  await vi.waitFor(() => {
    const states = stateUpdatesOf(
      updates.filter(update => update.sessionId === sessionId)
    );
    expect(states.at(-1)?.state).toBe('idle');
  });
}

describe('ACP prompt lifecycle', () => {
  it('resolves the insertion ack while the turn is still running', async () => {
    const { agent, fakes, close } = makeHarness(fake => ({
      ...fake,
      hold: true,
    }));
    await initialize(agent);
    const sessionId = await newSession(agent);

    const response = agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'hi' }],
    });

    await expect(response).resolves.toMatchObject({
      messageId: expect.any(String),
    });
    expect(requireFake(fakes).streaming).toBe(true);
    close();
  });

  it('reports the inserted prompt as a user_message upsert carrying the response messageId', async () => {
    const { agent, updates, close } = makeHarness();
    await initialize(agent);
    const sessionId = await newSession(agent);

    const response = await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'hi' }],
    });
    await awaitTurnEnd(updates, sessionId);

    expect(userMessagesOf(updates)).toEqual([
      {
        sessionUpdate: 'user_message',
        messageId: response.messageId,
        content: [{ type: 'text', text: 'hi' }],
      },
    ]);
    close();
  });

  it('emits running before the user message and idle after the streamed updates', async () => {
    const { agent, updates, close } = makeHarness();
    await initialize(agent);
    const sessionId = await newSession(agent);

    await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'hi' }],
    });
    await awaitTurnEnd(updates, sessionId);

    const kinds = updates.map(update => update.update.sessionUpdate);
    expect(kinds[0]).toBe('state_update');
    expect(stateUpdatesOf(updates)[0]?.state).toBe('running');
    expect(kinds[1]).toBe('user_message');
    expect(kinds.at(-1)).toBe('state_update');
    expect(stateUpdatesOf(updates).at(-1)).toEqual({
      sessionUpdate: 'state_update',
      state: 'idle',
      stopReason: 'end_turn',
    });
    close();
  });

  it('reports idle with stopReason cancelled after a cancelled turn', async () => {
    const { agent, fakes, updates, close } = makeHarness(fake => ({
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
    await agent.notify('session/cancel', { sessionId });
    await turn;
    await awaitTurnEnd(updates, sessionId);

    expect(stateUpdatesOf(updates).at(-1)).toEqual({
      sessionUpdate: 'state_update',
      state: 'idle',
      stopReason: 'cancelled',
    });
    close();
  });

  it('reports a failed turn as idle with the error stop reason after the insertion ack', async () => {
    const { agent, updates, close } = makeHarness(fake => ({
      ...fake,
      failure: 'model exploded',
    }));
    await initialize(agent);
    const sessionId = await newSession(agent);

    const response = await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'hi' }],
    });
    await awaitTurnEnd(updates, sessionId);

    expect(response.messageId).toBeTruthy();
    expect(stateUpdatesOf(updates).at(-1)).toEqual({
      sessionUpdate: 'state_update',
      state: 'idle',
      stopReason: 'error',
      error: { code: -32603, message: 'Internal error: model exploded' },
    });
    close();
  });

  it('holds a prompt behind a busy session and inserts it when the running turn reports idle', async () => {
    const { agent, fakes, updates, close } = makeHarness(fake => ({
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
    fake.release();

    const [firstResponse, secondResponse] = await Promise.all([first, second]);

    expect(firstResponse.messageId).toBeTruthy();
    expect(secondResponse.messageId).toBeTruthy();
    expect(fake.received).toEqual(['first', 'second']);
    // The held prompt ran as its own foreground turn: running after the
    // first turn's idle, never rejected for busy work.
    await vi.waitFor(() =>
      expect(stateUpdatesOf(updates).map(update => update.state)).toEqual([
        'running',
        'idle',
        'running',
        'idle',
      ])
    );
    close();
  });

  it('answers a queued prompt with -32800 when the session is cancelled before its insertion', async () => {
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
    await agent.notify('session/cancel', { sessionId });

    await expect(second).rejects.toMatchObject({ code: -32800 });
    await expect(first).resolves.toMatchObject({
      messageId: expect.any(String),
    });
    expect(fake.received).toEqual(['first']);
    close();
  });

  it('answers a queued prompt when the connection closes before its insertion', async () => {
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
    close();

    // The transport is gone, so the client sees the connection's own close
    // error rather than a JSON-RPC response; the queued prompt must not hang
    // waiting for an insertion that can never be reported.
    await expect(second).rejects.toThrow();
    await expect(first).resolves.toMatchObject({
      messageId: expect.any(String),
    });
    expect(fake.received).toEqual(['first']);
  });

  it('holds a prompt sent while a cancellation is in progress and inserts it after the cancelled work reports idle', async () => {
    const { agent, fakes, updates, close } = makeHarness(fake => ({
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
    await agent.notify('session/cancel', { sessionId });
    const second = agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'second' }],
    });

    const secondResponse = await second;

    expect(secondResponse.messageId).toBeTruthy();
    expect(fake.received).toEqual(['first', 'second']);
    // The cancelled turn was inserted, so its own request resolved; the
    // prompt sent after the cancel followed only after the cancelled work
    // reported idle.
    await first;
    await vi.waitFor(() =>
      expect(stateUpdatesOf(updates)).toEqual([
        { sessionUpdate: 'state_update', state: 'running' },
        {
          sessionUpdate: 'state_update',
          state: 'idle',
          stopReason: 'cancelled',
        },
        { sessionUpdate: 'state_update', state: 'running' },
        {
          sessionUpdate: 'state_update',
          state: 'idle',
          stopReason: 'end_turn',
        },
      ])
    );
    close();
  });

  it('reports the same lifecycle for a locally handled slash command', async () => {
    const { agent, fakes, updates, close } = makeHarness();
    await initialize(agent);
    const sessionId = await newSession(agent);

    await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: '/clear' }],
    });
    await awaitTurnEnd(updates, sessionId);

    expect(requireFake(fakes).cleared).toBe(true);
    expect(userMessagesOf(updates)).toEqual([
      {
        sessionUpdate: 'user_message',
        messageId: expect.any(String),
        content: [{ type: 'text', text: '/clear' }],
      },
    ]);
    expect(stateUpdatesOf(updates)).toEqual([
      { sessionUpdate: 'state_update', state: 'running' },
      { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' },
    ]);
    close();
  });

  it('leads a turn blocked on a permission request with requires_action and reports running when it resumes', async () => {
    const { agent, updates, close } = makeHarness(fake => ({
      ...fake,
      inputRequestAtStart: {
        title: 'Approval required',
        toolCallId: 'call-1',
        options: [
          { label: 'Approve', value: ToolSelectionOption.ALLOW },
          { label: 'Deny', value: ToolSelectionOption.DENY },
        ],
      },
    }));
    await initialize(agent);
    const sessionId = await newSession(agent);

    await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'hi' }],
    });
    await awaitTurnEnd(updates, sessionId);

    expect(stateUpdatesOf(updates)).toEqual([
      { sessionUpdate: 'state_update', state: 'requires_action' },
      { sessionUpdate: 'state_update', state: 'running' },
      { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' },
    ]);
    close();
  });

  it('leads a turn blocked on an elicitation with requires_action and reports running when it resumes', async () => {
    const { agent, updates, close } = makeHarness(fake => ({
      ...fake,
      inputRequestAtStart: {
        title: 'Choose',
        options: [
          { label: 'Door A', value: 'a' },
          { label: 'Door B', value: 'b' },
        ],
      },
    }));
    await initialize(agent, { elicitation: { form: {} } });
    const sessionId = await newSession(agent);

    await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'hi' }],
    });
    await awaitTurnEnd(updates, sessionId);

    expect(stateUpdatesOf(updates)).toEqual([
      { sessionUpdate: 'state_update', state: 'requires_action' },
      { sessionUpdate: 'state_update', state: 'running' },
      { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' },
    ]);
    close();
  });

  it('keeps a turn running when a permission request follows other activity', async () => {
    const { agent, updates, close } = makeHarness(fake => ({
      ...fake,
      inputRequest: {
        title: 'Approval required',
        toolCallId: 'call-1',
        options: [
          { label: 'Approve', value: ToolSelectionOption.ALLOW },
          { label: 'Deny', value: ToolSelectionOption.DENY },
        ],
      },
    }));
    await initialize(agent);
    const sessionId = await newSession(agent);

    await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'hi' }],
    });
    await awaitTurnEnd(updates, sessionId);

    expect(stateUpdatesOf(updates)).toEqual([
      { sessionUpdate: 'state_update', state: 'running' },
      { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' },
    ]);
    close();
  });
});

describe('ACP prompt idempotency', () => {
  it('answers a retried idempotency key with the original messageId without submitting twice', async () => {
    const { agent, fakes, close } = makeHarness();
    await initialize(agent);
    const sessionId = await newSession(agent);
    const fake = requireFake(fakes);

    const first = await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'hi' }],
      idempotencyKey: 'retry-1',
    });
    const second = await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'hi' }],
      idempotencyKey: 'retry-1',
    });

    expect(second.messageId).toBe(first.messageId);
    expect(fake.received).toEqual(['hi']);
    close();
  });

  it('shares the outcome of a held prompt when its idempotency key is retried', async () => {
    const { agent, fakes, close } = makeHarness(fake => ({
      ...fake,
      hold: true,
    }));
    await initialize(agent);
    const sessionId = await newSession(agent);
    const fake = requireFake(fakes);

    const running = agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'first' }],
    });
    await vi.waitFor(() => expect(fake.streaming).toBe(true));
    const original = agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'second' }],
      idempotencyKey: 'retry-1',
    });
    const retry = agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'second' }],
      idempotencyKey: 'retry-1',
    });
    fake.release();

    const [originalResponse, retryResponse] = await Promise.all([
      original,
      retry,
    ]);

    expect(retryResponse.messageId).toBe(originalResponse.messageId);
    expect(fake.received).toEqual(['first', 'second']);
    close();
    await running;
  });

  it('treats prompts without an idempotency key as independent submissions', async () => {
    const { agent, fakes, updates, close } = makeHarness();
    await initialize(agent);
    const sessionId = await newSession(agent);
    const fake = requireFake(fakes);

    const first = await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'hi' }],
    });
    await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'hi' }],
    });
    await awaitTurnEnd(updates, sessionId);

    expect(fake.received).toEqual(['hi', 'hi']);
    expect(first.messageId).toBeTruthy();
    close();
  });

  it('leaves the idempotency key unused when the prompt is rejected', async () => {
    const { agent, fakes, updates, close } = makeHarness();
    await initialize(agent);
    const sessionId = await newSession(agent);
    const fake = requireFake(fakes);

    await expect(
      agent.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'image', data: '', mimeType: 'image/png' }],
        idempotencyKey: 'retry-1',
      })
    ).rejects.toMatchObject({ code: -32602 });

    await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'hi' }],
      idempotencyKey: 'retry-1',
    });
    await awaitTurnEnd(updates, sessionId);

    expect(fake.received).toEqual(['hi']);
    close();
  });
});

describe('ACP user_message chunking', () => {
  it('streams a large prompt as user_message chunks under one messageId', async () => {
    const { agent, updates, close } = makeHarness();
    await initialize(agent);
    const sessionId = await newSession(agent);
    const text = 'a'.repeat(10_000);

    const response = await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text }],
    });
    await awaitTurnEnd(updates, sessionId);

    const messages = userMessagesOf(updates);
    const chunks = userMessageChunksOf(updates);
    expect(messages).toHaveLength(1);
    expect(messages[0]?.messageId).toBe(response.messageId);
    expect(messages[0]?.content).toEqual([
      { type: 'text', text: 'a'.repeat(4096) },
    ]);
    expect(chunks.map(chunk => chunk.messageId)).toEqual([
      response.messageId,
      response.messageId,
    ]);
    expect(chunks.map(chunk => chunk.content)).toEqual([
      { type: 'text', text: 'a'.repeat(4096) },
      { type: 'text', text: 'a'.repeat(1808) },
    ]);
    close();
  });
});

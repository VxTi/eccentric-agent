import {
  client,
  type AnyMessage,
  type ClientApp,
  type ClientContext,
  type UpdateSessionNotification,
} from '@agentclientprotocol/sdk/experimental/v2';
import { type Agent } from '@eccentric-agent/core';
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

const TEST_CWD = '/tmp/acp-thought-test-cwd';

beforeEach(useApplicationLogFixture);
afterEach(teardownApplicationLogFixture);

interface Harness {
  agent: ClientContext;
  updates: UpdateSessionNotification[];
  fakes: FakeAgent[];
  close: () => void;
}

// Manually pumped pipe instead of two TransformStreams: a TransformStream
// side stays open when the peer connection closes.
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

function makeHarness(configs: FakeAgentProps[]): Harness {
  const fakes: FakeAgent[] = [];
  const acp = new AcpV2({
    agentFactory: factoryProps => {
      const fake = new FakeAgent({
        ...factoryProps,
        ...configs[fakes.length],
      });
      fakes.push(fake);
      return fake as unknown as Agent;
    },
  });

  const updates: UpdateSessionNotification[] = [];
  const clientApp = client({ name: 'test-client' });
  clientApp.onNotification('session/update', ctx => {
    updates.push(ctx.params);
  });

  const pipe = connectOverPipe(acp, clientApp);
  return { agent: pipe.agent, updates, fakes, close: pipe.close };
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

async function prompt(
  agent: ClientContext,
  updates: UpdateSessionNotification[],
  sessionId: string
): Promise<void> {
  await agent.request('session/prompt', {
    sessionId,
    prompt: [{ type: 'text', text: 'hi' }],
  });
  await awaitTurnEnd(updates, sessionId);
}

type ThoughtChunkNotification = UpdateSessionNotification & {
  update: Extract<
    UpdateSessionNotification['update'],
    { sessionUpdate: 'agent_thought_chunk' }
  >;
};

type MessageChunkNotification = UpdateSessionNotification & {
  update: Extract<
    UpdateSessionNotification['update'],
    { sessionUpdate: 'agent_message_chunk' }
  >;
};

function thoughtChunksOf(
  updates: UpdateSessionNotification[]
): ThoughtChunkNotification[] {
  return updates.filter(
    (notification): notification is ThoughtChunkNotification =>
      notification.update.sessionUpdate === 'agent_thought_chunk'
  );
}

function messageChunksOf(
  updates: UpdateSessionNotification[]
): MessageChunkNotification[] {
  return updates.filter(
    (notification): notification is MessageChunkNotification =>
      notification.update.sessionUpdate === 'agent_message_chunk'
  );
}

describe('ACP agent_thought_chunk streaming', () => {
  it('maps accumulated reasoning to incremental thought chunks with a distinct message id', async () => {
    const { agent, updates, close } = makeHarness([
      {
        reasoning: [
          { id: 'r1', content: 'a' },
          { id: 'r1', content: 'ab' },
          { id: 'r1', content: 'abc' },
        ],
        script: ['Hello', ', ', 'world'],
      },
    ]);
    await initialize(agent);
    const sessionId = await newSession(agent);

    await prompt(agent, updates, sessionId);

    const thoughtChunks = thoughtChunksOf(updates);
    expect(thoughtChunks.map(chunk => chunk.update.content)).toEqual([
      { type: 'text', text: 'a' },
      { type: 'text', text: 'b' },
      { type: 'text', text: 'c' },
    ]);
    for (const chunk of thoughtChunks) {
      expect(chunk.sessionId).toBe(sessionId);
      expect(chunk.update.messageId).toBe('r1');
    }
    // Regression: the assistant text stream is unchanged, and its message id
    // is distinct from the reasoning block's.
    const messageChunks = messageChunksOf(updates);
    expect(messageChunks.map(chunk => chunk.update.content)).toEqual([
      { type: 'text', text: 'Hello' },
      { type: 'text', text: ', ' },
      { type: 'text', text: 'world' },
    ]);
    const assistantMessageId = messageChunks[0]!.update.messageId;
    for (const chunk of messageChunks) {
      expect(chunk.update.messageId).toBe(assistantMessageId);
      expect(chunk.update.messageId).not.toBe('r1');
    }
    close();
  });

  it('resets the thought diff tracking when a reasoning block ends', async () => {
    const { agent, updates, close } = makeHarness([
      {
        // A second block restarts from empty text; without the reset its
        // chunks would be suppressed as already-forwarded suffixes.
        reasoning: [
          { id: 'r1', content: 'a' },
          { id: 'r1', content: 'ab' },
          { id: 'r2', content: 'a' },
          { id: 'r2', content: 'ab' },
        ],
      },
    ]);
    await initialize(agent);
    const sessionId = await newSession(agent);

    await prompt(agent, updates, sessionId);

    const thoughtChunks = thoughtChunksOf(updates);
    expect(thoughtChunks.map(chunk => chunk.update.content)).toEqual([
      { type: 'text', text: 'a' },
      { type: 'text', text: 'b' },
      { type: 'text', text: 'a' },
      { type: 'text', text: 'b' },
    ]);
    expect(thoughtChunks.map(chunk => chunk.update.messageId)).toEqual([
      'r1',
      'r1',
      'r2',
      'r2',
    ]);
    close();
  });
});

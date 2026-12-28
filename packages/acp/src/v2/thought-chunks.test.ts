import {
  client,
  type ClientContext,
  type UpdateSessionNotification,
} from '@agentclientprotocol/sdk/experimental/v2';
import type { SessionId } from '@eccentric-agent/core';
import {
  mockAgent,
  mockAgentInstance,
} from '@eccentric-agent/core/__testutils__/agent-fixtures';
import {
  type MockAgent,
  type MockAgentProps,
} from '@eccentric-agent/core/__testutils__/mock-agent';
import { describe, expect, it, vi } from 'vitest';
import { AcpV2 } from './acp';
import { connectOverPipe, initializeV2, newSession } from '../__testutils__';

interface Harness {
  agent: ClientContext;
  updates: UpdateSessionNotification[];
  mocks: MockAgent[];
  close: () => void;
}

function makeHarness(configs: MockAgentProps[]): Harness {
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

  const pipe = connectOverPipe(acp, clientApp);
  return { agent: pipe.connection.agent, updates, mocks, close: pipe.close };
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
    await initializeV2(agent);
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
    await initializeV2(agent);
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

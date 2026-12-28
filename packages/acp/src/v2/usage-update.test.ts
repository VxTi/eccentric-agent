import {
  client,
  type ClientContext,
  type UpdateSessionNotification,
} from '@agentclientprotocol/sdk/experimental/v2';
import { createSessionId, type SessionId } from '@eccentric-agent/core';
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

type UsageUpdateNotification = UpdateSessionNotification & {
  update: Extract<
    UpdateSessionNotification['update'],
    { sessionUpdate: 'usage_update' }
  >;
};

function usageUpdatesOf(
  updates: UpdateSessionNotification[]
): UsageUpdateNotification[] {
  return updates.filter(
    (notification): notification is UsageUpdateNotification =>
      notification.update.sessionUpdate === 'usage_update'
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

describe('ACP usage_update mapping', () => {
  it('maps a CONTEXT_USAGE event for session A to one usage_update on session A only', async () => {
    const { agent, updates, mocks, close } = makeHarness([
      {
        hold: true,
        contextWindow: 163_000,
        contextUsages: [{ input: 300, output: 120 }],
      },
      { hold: true },
    ]);
    await initializeV2(agent);
    const sessionIdA = await newSession(agent);
    const sessionIdB = await newSession(agent);

    const turnA = prompt(agent, updates, sessionIdA);
    const turnB = prompt(agent, updates, sessionIdB);
    await vi.waitFor(() => expect(mocks[0]!.streaming).toBe(true));
    await vi.waitFor(() => expect(mocks[1]!.streaming).toBe(true));

    mocks[0]!.release();
    mocks[1]!.release();
    await Promise.all([turnA, turnB]);

    const usageUpdates = usageUpdatesOf(updates);
    expect(usageUpdates).toHaveLength(1);
    expect(usageUpdates[0]!.sessionId).toBe(sessionIdA);
    expect(usageUpdates[0]!.update.used).toBe(420);
    expect(usageUpdates[0]!.update.size).toBe(163_000);
    close();
  });

  it('does not produce a usage_update for a sub-agent CONTEXT_USAGE event', async () => {
    const { agent, updates, close } = makeHarness([
      {
        contextWindow: 163_000,
        // A sub-agent mints its own session id; its usage never occupies
        // the primary window.
        contextUsages: [
          { input: 300, output: 120, asSessionId: createSessionId() },
        ],
      },
    ]);
    await initializeV2(agent);
    const sessionIdA = await newSession(agent);

    await prompt(agent, updates, sessionIdA);

    expect(usageUpdatesOf(updates)).toEqual([]);
    close();
  });

  it('produces a usage_update with used and size set for each completed step, without summing snapshots', async () => {
    const { agent, updates, close } = makeHarness([
      {
        contextWindow: 163_000,
        // The second step's snapshot replaces the first instead of
        // accumulating.
        contextUsages: [
          { input: 100, output: 10 },
          { input: 210, output: 20 },
        ],
      },
    ]);
    await initializeV2(agent);
    const sessionIdA = await newSession(agent);

    await prompt(agent, updates, sessionIdA);
    await prompt(agent, updates, sessionIdA);

    const usageUpdates = usageUpdatesOf(updates);
    expect(usageUpdates).toHaveLength(2);
    expect(usageUpdates[0]!.sessionId).toBe(sessionIdA);
    expect(usageUpdates[0]!.update.used).toBe(110);
    expect(usageUpdates[0]!.update.size).toBe(163_000);
    expect(usageUpdates[1]!.update.used).toBe(230);
    expect(usageUpdates[1]!.update.size).toBe(163_000);
    close();
  });

  it('sends no cost field', async () => {
    const { agent, updates, close } = makeHarness([
      {
        contextWindow: 163_000,
        contextUsages: [{ input: 300, output: 120 }],
      },
    ]);
    await initializeV2(agent);
    const sessionIdA = await newSession(agent);

    await prompt(agent, updates, sessionIdA);

    const usageUpdates = usageUpdatesOf(updates);
    expect(usageUpdates).toHaveLength(1);
    expect(usageUpdates[0]!.update).not.toHaveProperty('cost');
    close();
  });
});

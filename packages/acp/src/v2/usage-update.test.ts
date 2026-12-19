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

const TEST_CWD = '/tmp/acp-usage-test-cwd';

beforeEach(useApplicationLogFixture);
afterEach(teardownApplicationLogFixture);

interface Harness {
  agent: ClientContext;
  updates: UpdateSessionNotification[];
  fakes: FakeAgent[];
  close: () => void;
}

// Manually pumped pipe instead of two TransformStreams: a TransformStream
// side stays open when the peer connection closes, so a dropped client could
// never be simulated.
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

describe('ACP usage_update mapping', () => {
  it('maps a CONTEXT_USAGE event for session A to one usage_update on session A only', async () => {
    const { agent, updates, fakes, close } = makeHarness([
      {
        hold: true,
        contextWindow: 163_000,
        contextUsages: [{ input: 300, output: 120 }],
      },
      { hold: true },
    ]);
    await initialize(agent);
    const sessionIdA = await newSession(agent);
    const sessionIdB = await newSession(agent);

    const turnA = prompt(agent, updates, sessionIdA);
    const turnB = prompt(agent, updates, sessionIdB);
    await vi.waitFor(() => expect(fakes[0]!.streaming).toBe(true));
    await vi.waitFor(() => expect(fakes[1]!.streaming).toBe(true));

    fakes[0]!.release();
    fakes[1]!.release();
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
          { input: 300, output: 120, asSessionId: 'sub-agent-1' },
        ],
      },
    ]);
    await initialize(agent);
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
    await initialize(agent);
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
    await initialize(agent);
    const sessionIdA = await newSession(agent);

    await prompt(agent, updates, sessionIdA);

    const usageUpdates = usageUpdatesOf(updates);
    expect(usageUpdates).toHaveLength(1);
    expect(usageUpdates[0]!.update).not.toHaveProperty('cost');
    close();
  });
});

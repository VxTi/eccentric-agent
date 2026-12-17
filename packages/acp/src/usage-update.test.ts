import { EventEmitter } from 'node:events';
import {
  client,
  type AnyMessage,
  type ClientApp,
  type ClientContext,
  type SessionNotification,
} from '@agentclientprotocol/sdk';
import {
  type Agent,
  AgentEvents,
  emitEvent,
  EventName,
} from '@eccentric-agent/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACP } from './acp';
import {
  teardownApplicationLogFixture,
  useApplicationLogFixture,
} from './__testutils__';

vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const { fakeNodeFsModule } =
    await import('@eccentric-agent/utils/__testutils__/fake-fs');
  return fakeNodeFsModule(actual);
});

const TEST_CWD = '/tmp/acp-usage-test-cwd';

beforeEach(useApplicationLogFixture);
afterEach(teardownApplicationLogFixture);

/** One CONTEXT_USAGE event the fake emits while a turn runs. */
interface EmittedUsage {
  input: number;
  output: number;
  /** Emitted under another session's id, as a sub-agent would. */
  asSessionId?: string;
}

interface FakeAgentProps {
  /** Supplied by the harness merge with the factory props. */
  signal?: AbortSignal;
  cwd?: string;
  sessionId?: string;
  /** Context window of the fake model the agent reports. */
  contextWindow?: number;
  /** One entry is consumed per turn's `submitMessage`. */
  contextUsages?: EmittedUsage[];
  /** Keeps `submitMessage` pending until `release` resolves it. */
  hold?: boolean;
}

class FakeAgent extends EventEmitter {
  readonly sessionId: string;
  private readonly _contextWindow: number;
  private readonly _contextUsages: EmittedUsage[];
  private _hold: boolean;
  private _streaming = false;
  private _release?: () => void;

  constructor({
    signal,
    sessionId,
    contextWindow,
    contextUsages = [],
    hold = false,
  }: FakeAgentProps) {
    super();
    this.sessionId = sessionId ?? crypto.randomUUID();
    this._contextWindow = contextWindow ?? 163_000;
    this._contextUsages = [...contextUsages];
    this._hold = hold;
    signal?.addEventListener('abort', () => this.interrupt(), { once: true });
  }

  get streaming(): boolean {
    return this._streaming;
  }

  /** The mapper reads the active model's context window for `size`. */
  get model(): { contextWindow: number } {
    return { contextWindow: this._contextWindow };
  }

  loadSkills(): Promise<boolean> {
    return Promise.resolve(true);
  }

  async submitMessage(): Promise<void> {
    const usage = this._contextUsages.shift();
    if (usage) {
      // Usage channels emit on the process-wide bus, not the agent instance,
      // so the fake mirrors that split.
      emitEvent(EventName.CONTEXT_USAGE, usage.asSessionId ?? this.sessionId, {
        input: usage.input,
        output: usage.output,
      });
    }
    this._streaming = true;
    if (this._hold) {
      // Hold is one-shot: a later release must complete the turn.
      this._hold = false;
      await new Promise<void>(resolve => {
        this._release = resolve;
      });
    }
    this._streaming = false;
  }

  interrupt(): void {
    this.emit(AgentEvents.TURN_INTERRUPTED);
    this._release?.();
  }

  release(): void {
    this._release?.();
  }
}

interface Harness {
  agent: ClientContext;
  updates: SessionNotification[];
  fakes: FakeAgent[];
  close: () => void;
}

// Manually pumped pipe instead of two TransformStreams: a TransformStream
// side stays open when the peer connection closes, so a dropped client could
// never be simulated.
function connectOverPipe(
  acp: ACP,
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
  const acp = new ACP({
    agentFactory: factoryProps => {
      const fake = new FakeAgent({
        ...factoryProps,
        ...configs[fakes.length],
      });
      fakes.push(fake);
      return fake as unknown as Agent;
    },
  });

  const updates: SessionNotification[] = [];
  const clientApp = client({ name: 'test-client' });
  clientApp.onNotification('session/update', ctx => {
    updates.push(ctx.params);
  });

  const pipe = connectOverPipe(acp, clientApp);
  return { agent: pipe.agent, updates, fakes, close: pipe.close };
}

async function initialize(agent: ClientContext): Promise<void> {
  await agent.request('initialize', {
    protocolVersion: 1,
    clientInfo: { name: 'test-client', version: '1.0.0' },
  });
}

async function newSession(agent: ClientContext): Promise<string> {
  const response = await agent.request('session/new', {
    cwd: TEST_CWD,
    mcpServers: [],
  });
  return response.sessionId;
}

type UsageUpdateNotification = SessionNotification & {
  update: Extract<
    SessionNotification['update'],
    { sessionUpdate: 'usage_update' }
  >;
};

function usageUpdatesOf(
  updates: SessionNotification[]
): UsageUpdateNotification[] {
  return updates.filter(
    (notification): notification is UsageUpdateNotification =>
      notification.update.sessionUpdate === 'usage_update'
  );
}

function prompt(agent: ClientContext, sessionId: string): Promise<unknown> {
  return agent.request('session/prompt', {
    sessionId,
    prompt: [{ type: 'text', text: 'hi' }],
  });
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

    const turnA = prompt(agent, sessionIdA);
    const turnB = prompt(agent, sessionIdB);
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

    await prompt(agent, sessionIdA);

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

    await prompt(agent, sessionIdA);
    await prompt(agent, sessionIdA);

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

    await prompt(agent, sessionIdA);

    const usageUpdates = usageUpdatesOf(updates);
    expect(usageUpdates).toHaveLength(1);
    expect(usageUpdates[0]!.update).not.toHaveProperty('cost');
    close();
  });
});

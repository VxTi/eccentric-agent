import { EventEmitter } from 'node:events';
import {
  client,
  type AnyMessage,
  type ClientApp,
  type ClientCapabilities,
  type ClientContext,
  type Plan,
  type PlanEntry,
  type SessionNotification,
} from '@agentclientprotocol/sdk';
import { AgentEvents, StatusFlag, type Agent } from '@eccentric-agent/core';
import {
  BitSet,
  DeferredTaskStatus,
  type Message,
  MessageType,
} from '@eccentric-agent/utils';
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

const TEST_CWD = '/tmp/acp-plan-test-cwd';

beforeEach(useApplicationLogFixture);
afterEach(teardownApplicationLogFixture);

const PLAN_ONLY: ClientCapabilities = { plan: {} };

interface DeferredTaskSpec {
  goal: string;
  status: DeferredTaskStatus;
  report?: string;
}

interface FakeAgentProps {
  signal: AbortSignal;
  cwd: string;
  sessionId?: string;
  /** DEFERRED_TASK snapshots emitted on the agent bus, in order. */
  deferred?: Record<string, DeferredTaskSpec>[];
}

class FakeAgent extends EventEmitter {
  readonly sessionId: string;
  readonly received: string[] = [];
  readonly status = new BitSet<StatusFlag>(StatusFlag.NONE);
  private readonly _deferred: Record<string, DeferredTaskSpec>[];

  constructor({ signal, sessionId, deferred = [] }: FakeAgentProps) {
    super();
    this.sessionId = sessionId ?? crypto.randomUUID();
    this._deferred = deferred;
    signal.addEventListener(
      'abort',
      () => this.emit(AgentEvents.TURN_INTERRUPTED),
      { once: true }
    );
  }

  loadSkills(): Promise<boolean> {
    return Promise.resolve(true);
  }

  submitMessage(message: string): void {
    this.received.push(message);
    this._deferred.forEach((deferredTasks, index) => {
      this.emit(AgentEvents.MESSAGE, {
        type: MessageType.DEFERRED_TASK,
        id: `channel-${index}-deferred`,
        deferredTasks,
      } satisfies Message);
    });
  }
}

interface Harness {
  agent: ClientContext;
  updates: SessionNotification[];
  fakes: FakeAgent[];
  close: () => void;
}

// Manually pumped pipe instead of two TransformStreams: a TransformStream
// side stays open when the peer connection closes.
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

function makeHarness(
  configureFake: (props: FakeAgentProps) => FakeAgentProps = fake => fake
): Harness {
  const fakes: FakeAgent[] = [];
  const acp = new ACP({
    agentFactory: factoryProps => {
      const fake = new FakeAgent(configureFake(factoryProps));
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

async function initialize(
  agent: ClientContext,
  clientCapabilities?: ClientCapabilities
): Promise<void> {
  await agent.request('initialize', {
    protocolVersion: 1,
    clientInfo: { name: 'test-client', version: '1.0.0' },
    ...(clientCapabilities ? { clientCapabilities } : {}),
  });
}

async function newSession(agent: ClientContext): Promise<string> {
  const response = await agent.request('session/new', {
    cwd: TEST_CWD,
    mcpServers: [],
  });
  return response.sessionId;
}

async function prompt(agent: ClientContext, sessionId: string): Promise<void> {
  await agent.request('session/prompt', {
    sessionId,
    prompt: [{ type: 'text', text: 'hi' }],
  });
}

function planUpdatesOf(
  updates: SessionNotification[]
): Array<SessionNotification & { update: Plan }> {
  return updates.filter(
    (update): update is SessionNotification & { update: Plan } =>
      update.update.sessionUpdate === 'plan'
  );
}

function entry(
  goal: string,
  status: PlanEntry['status'],
  content = goal
): PlanEntry {
  return { content, priority: 'medium', status };
}

const GOAL_A = 'Rename the symbol in every caller';
const GOAL_B = 'Run the test suite and repair failures';

describe('ACP plan updates', () => {
  it('maps a deferred-task sequence to full-snapshot plan updates in order', async () => {
    const { agent, updates, close } = makeHarness(fake => ({
      ...fake,
      deferred: [
        {
          a: { goal: GOAL_A, status: DeferredTaskStatus.PENDING },
          b: { goal: GOAL_B, status: DeferredTaskStatus.PENDING },
        },
        {
          a: { goal: GOAL_A, status: DeferredTaskStatus.RUNNING },
          b: { goal: GOAL_B, status: DeferredTaskStatus.PENDING },
        },
        {
          a: { goal: GOAL_A, status: DeferredTaskStatus.SUCCEEDED },
          b: { goal: GOAL_B, status: DeferredTaskStatus.RUNNING },
        },
        {
          a: { goal: GOAL_A, status: DeferredTaskStatus.SUCCEEDED },
          b: { goal: GOAL_B, status: DeferredTaskStatus.SUCCEEDED },
        },
      ],
    }));

    await initialize(agent, PLAN_ONLY);
    const sessionId = await newSession(agent);
    await prompt(agent, sessionId);

    const planUpdates = planUpdatesOf(updates);
    expect(planUpdates).toHaveLength(5);
    for (const update of planUpdates) {
      expect(update.sessionId).toBe(sessionId);
      expect(update.update.sessionUpdate).toBe('plan');
    }
    expect(planUpdates.map(update => update.update.entries)).toEqual([
      [entry(GOAL_A, 'pending'), entry(GOAL_B, 'pending')],
      [entry(GOAL_A, 'in_progress'), entry(GOAL_B, 'pending')],
      [entry(GOAL_A, 'completed'), entry(GOAL_B, 'in_progress')],
      [entry(GOAL_A, 'completed'), entry(GOAL_B, 'completed')],
      [],
    ]);
    close();
  });

  it('maps a failed task to completed with its report in the content', async () => {
    const report = 'Skipped: a task it depends on failed.';
    const { agent, updates, close } = makeHarness(fake => ({
      ...fake,
      deferred: [
        {
          a: {
            goal: GOAL_A,
            status: DeferredTaskStatus.FAILED,
            report,
          },
          b: { goal: GOAL_B, status: DeferredTaskStatus.SUCCEEDED },
        },
      ],
    }));

    await initialize(agent, PLAN_ONLY);
    const sessionId = await newSession(agent);
    await prompt(agent, sessionId);

    const planUpdates = planUpdatesOf(updates);
    expect(planUpdates).toHaveLength(2);
    expect(planUpdates[0]?.update.entries).toEqual([
      entry(GOAL_A, 'completed', `${GOAL_A} — ${report}`),
      entry(GOAL_B, 'completed'),
    ]);
    expect(planUpdates[1]?.update.entries).toEqual([]);
    close();
  });

  it('sends no plan updates to a client without the plan capability', async () => {
    const { agent, updates, close } = makeHarness(fake => ({
      ...fake,
      deferred: [
        {
          a: { goal: GOAL_A, status: DeferredTaskStatus.PENDING },
          b: { goal: GOAL_B, status: DeferredTaskStatus.SUCCEEDED },
        },
      ],
    }));

    await initialize(agent);
    const sessionId = await newSession(agent);
    await prompt(agent, sessionId);

    expect(planUpdatesOf(updates)).toEqual([]);
    close();
  });
});

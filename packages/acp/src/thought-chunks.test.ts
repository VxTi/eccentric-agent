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
  type ReasoningDelta,
  AgentEvents,
} from '@eccentric-agent/core';
import { type Message, MessageType } from '@eccentric-agent/utils';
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

const TEST_CWD = '/tmp/acp-thought-test-cwd';

beforeEach(useApplicationLogFixture);
afterEach(teardownApplicationLogFixture);

interface FakeAgentProps {
  /** Supplied by the harness merge with the factory props. */
  signal?: AbortSignal;
  cwd?: string;
  sessionId?: string;
  /** REASONING_DELTA events emitted at the top of the turn, in order. */
  reasoning?: ReasoningDelta[];
  /** Deltas emitted as cumulative ASSISTANT messages under one id. */
  script?: string[];
}

class FakeAgent extends EventEmitter {
  readonly sessionId: string;
  private readonly _reasoning: ReasoningDelta[];
  private readonly _script: string[];

  constructor({
    signal,
    sessionId,
    reasoning = [],
    script = [],
  }: FakeAgentProps) {
    super();
    this.sessionId = sessionId ?? crypto.randomUUID();
    this._reasoning = reasoning;
    this._script = script;
    signal?.addEventListener('abort', () => this.interrupt(), { once: true });
  }

  submitMessage(): void {
    for (const delta of this._reasoning) {
      this.emit(AgentEvents.REASONING_DELTA, delta);
    }
    let content = '';
    const id = crypto.randomUUID();
    for (const delta of this._script) {
      content += delta;
      this.emit(AgentEvents.MESSAGE, {
        type: MessageType.ASSISTANT,
        id,
        content,
      } satisfies Message);
    }
  }

  interrupt(): void {
    this.emit(AgentEvents.TURN_INTERRUPTED);
  }

  cancelStreaming(): void {
    this.interrupt();
  }

  loadSkills(): Promise<boolean> {
    return Promise.resolve(true);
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

function prompt(agent: ClientContext, sessionId: string): Promise<unknown> {
  return agent.request('session/prompt', {
    sessionId,
    prompt: [{ type: 'text', text: 'hi' }],
  });
}

type ThoughtChunkNotification = SessionNotification & {
  update: Extract<
    SessionNotification['update'],
    { sessionUpdate: 'agent_thought_chunk' }
  >;
};

type MessageChunkNotification = SessionNotification & {
  update: Extract<
    SessionNotification['update'],
    { sessionUpdate: 'agent_message_chunk' }
  >;
};

function thoughtChunksOf(
  updates: SessionNotification[]
): ThoughtChunkNotification[] {
  return updates.filter(
    (notification): notification is ThoughtChunkNotification =>
      notification.update.sessionUpdate === 'agent_thought_chunk'
  );
}

function messageChunksOf(
  updates: SessionNotification[]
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

    await prompt(agent, sessionId);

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

    await prompt(agent, sessionId);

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

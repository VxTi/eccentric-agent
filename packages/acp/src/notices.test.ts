import { EventEmitter } from 'node:events';
import {
  client,
  type AnyMessage,
  type ClientApp,
  type ClientCapabilities,
  type ClientContext,
  type SessionNotification,
} from '@agentclientprotocol/sdk';
import { AgentEvents, StatusFlag, type Agent } from '@eccentric-agent/core';
import { BitSet, type Message, MessageType } from '@eccentric-agent/utils';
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

const TEST_CWD = '/tmp/acp-notices-test-cwd';

beforeEach(useApplicationLogFixture);
afterEach(teardownApplicationLogFixture);

const NOTICES_ONLY: ClientCapabilities = { session: { notices: {} } };
const COMPACTION_ONLY: ClientCapabilities = { session: { compaction: {} } };

interface FakeAgentProps {
  signal: AbortSignal;
  cwd: string;
  sessionId?: string;
  /** Deltas emitted as cumulative ASSISTANT messages under one id. */
  script?: string[];
  /** GENERIC messages emitted on the agent bus before the script. */
  notices?: Message[];
  /** Drives the compaction status flags like core's compaction does. */
  compaction?: 'succeeded' | 'failed';
}

class FakeAgent extends EventEmitter {
  readonly sessionId: string;
  readonly received: string[] = [];
  readonly status = new BitSet<StatusFlag>(StatusFlag.NONE);
  private readonly _script: string[];
  private readonly _notices: Message[];
  private readonly _compaction?: FakeAgentProps['compaction'];

  constructor({
    signal,
    sessionId,
    script = [],
    notices = [],
    compaction,
  }: FakeAgentProps) {
    super();
    this.sessionId = sessionId ?? crypto.randomUUID();
    this._script = script;
    this._notices = notices;
    this._compaction = compaction;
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
    this._notices.forEach(notice => this.emit(AgentEvents.MESSAGE, notice));
    if (this._compaction === 'succeeded') {
      // Mirrors core: flag set first, then the end message, then cleared.
      this.status.set(StatusFlag.COMPACTING_CONTEXT);
      this.emit(AgentEvents.MESSAGE, {
        type: MessageType.GENERIC,
        id: crypto.randomUUID(),
        content:
          'Context window nearing capacity — earlier conversation summarized.',
      });
      this.status.clear(StatusFlag.COMPACTING_CONTEXT);
    }
    if (this._compaction === 'failed') {
      // Mirrors core's catch: the failed bit replaces the compacting bit in
      // one update, then the failure message is emitted.
      this.status.set(StatusFlag.COMPACTING_CONTEXT);
      this.status.update({
        clear: [StatusFlag.COMPACTING_CONTEXT],
        set: [StatusFlag.COMPACTING_CONTEXT_FAILED],
      });
      this.emit(AgentEvents.MESSAGE, {
        type: MessageType.GENERIC,
        id: crypto.randomUUID(),
        failure: true,
        content: 'Context compaction failed: boom',
      });
    }
    let content = '';
    const id = crypto.randomUUID();
    for (const delta of this._script) {
      content += delta;
      this.emit(AgentEvents.MESSAGE, {
        type: MessageType.ASSISTANT,
        id,
        content,
      });
    }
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

function textChunksOf(updates: SessionNotification[]): string[] {
  return updates.flatMap(update => {
    if (update.update.sessionUpdate !== 'agent_message_chunk') return [];

    const content = update.update.content;
    return content.type === 'text' ? [content.text] : [];
  });
}

function noticesOf(updates: SessionNotification[]) {
  return updates
    .map(update => update.update)
    .filter(update => update.sessionUpdate === 'notice');
}

function compactionUpdatesOf(updates: SessionNotification[]) {
  return updates
    .map(update => update.update)
    .filter(update => update.sessionUpdate === 'compaction_update');
}

describe('ACP notices', () => {
  it('sends a compaction failure as an error notice to a notices-capable client', async () => {
    const { agent, updates, close } = makeHarness(fake => ({
      ...fake,
      compaction: 'failed',
    }));

    await initialize(agent, NOTICES_ONLY);
    const sessionId = await newSession(agent);
    await prompt(agent, sessionId);

    expect(noticesOf(updates)).toEqual([
      {
        sessionUpdate: 'notice',
        severity: 'error',
        title: 'Context compaction failed: boom',
      },
    ]);
    expect(textChunksOf(updates)).toEqual([]);
    close();
  });

  it('sends a compaction failure as assistant text when the client lacks notices', async () => {
    const { agent, updates, close } = makeHarness(fake => ({
      ...fake,
      compaction: 'failed',
    }));

    await initialize(agent);
    const sessionId = await newSession(agent);
    await prompt(agent, sessionId);

    expect(textChunksOf(updates)).toEqual(['Context compaction failed: boom']);
    expect(noticesOf(updates)).toEqual([]);
    close();
  });

  it('never forwards a generic message as agent_message_chunk for a notices-capable client', async () => {
    const interruption: Message = {
      type: MessageType.GENERIC,
      id: 'interrupt-1',
      content: 'Interrupted',
    };
    const { agent, updates, close } = makeHarness(fake => ({
      ...fake,
      script: ['Hello', ', ', 'world'],
      notices: [interruption],
    }));

    await initialize(agent, NOTICES_ONLY);
    const sessionId = await newSession(agent);
    await prompt(agent, sessionId);

    expect(textChunksOf(updates)).toEqual(['Hello', ', ', 'world']);
    expect(noticesOf(updates)).toEqual([
      { sessionUpdate: 'notice', severity: 'info', title: 'Interrupted' },
    ]);
    close();
  });

  it('forwards a generic notice only once even when re-emitted', async () => {
    const notice: Message = {
      type: MessageType.GENERIC,
      id: 'notice-1',
      content: 'mind the gap',
    };
    const { agent, updates, close } = makeHarness(fake => ({
      ...fake,
      notices: [notice, notice],
    }));

    await initialize(agent, NOTICES_ONLY);
    const sessionId = await newSession(agent);
    await prompt(agent, sessionId);

    expect(noticesOf(updates)).toEqual([
      { sessionUpdate: 'notice', severity: 'info', title: 'mind the gap' },
    ]);
    close();
  });
});

describe('ACP compaction updates', () => {
  it('reports compaction start and end as compaction_update to a compaction-capable client', async () => {
    const { agent, updates, close } = makeHarness(fake => ({
      ...fake,
      compaction: 'succeeded',
    }));

    await initialize(agent, COMPACTION_ONLY);
    const sessionId = await newSession(agent);
    await prompt(agent, sessionId);

    const compactionUpdates = compactionUpdatesOf(updates);
    expect(compactionUpdates.map(update => update.status)).toEqual([
      'in_progress',
      'completed',
    ]);
    expect(
      new Set(compactionUpdates.map(update => update.compactionId)).size
    ).toBe(1);
    // The text fallback is kept for a client without the notices capability.
    expect(textChunksOf(updates)).toEqual([
      'Context window nearing capacity — earlier conversation summarized.',
    ]);
    close();
  });

  it('reports a failed compaction with the failed status and error details', async () => {
    const { agent, updates, close } = makeHarness(fake => ({
      ...fake,
      compaction: 'failed',
    }));

    await initialize(agent, COMPACTION_ONLY);
    const sessionId = await newSession(agent);
    await prompt(agent, sessionId);

    const compactionUpdates = compactionUpdatesOf(updates);
    expect(compactionUpdates.map(update => update.status)).toEqual([
      'in_progress',
      'failed',
    ]);
    expect(compactionUpdates[1]?.error).toBe('Context compaction failed');
    close();
  });

  it('sends no compaction_update to a client without the compaction capability', async () => {
    const { agent, updates, close } = makeHarness(fake => ({
      ...fake,
      compaction: 'succeeded',
    }));

    await initialize(agent);
    const sessionId = await newSession(agent);
    await prompt(agent, sessionId);

    expect(compactionUpdatesOf(updates)).toEqual([]);
    close();
  });
});

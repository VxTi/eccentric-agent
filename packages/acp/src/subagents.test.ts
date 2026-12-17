import { EventEmitter } from 'node:events';
import {
  client,
  type AnyMessage,
  type ClientApp,
  type ClientContext,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionNotification,
} from '@agentclientprotocol/sdk';
import {
  type Agent,
  AgentEvents,
  emitEvent,
  EventName,
  requestUserInput,
  type SelectedInputOption,
  ToolSelectionOption,
  type UserInputRequest,
} from '@eccentric-agent/core';
import {
  type Message,
  MessageType,
  type ToolCallMessage,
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

const TEST_CWD = '/tmp/acp-subagent-test-cwd';

beforeEach(useApplicationLogFixture);
afterEach(teardownApplicationLogFixture);

/** The scripted traffic of one delegated task, emitted when the turn runs. */
interface FakeSubagent {
  /** Defaults to a fresh id, like core's SubAgent. */
  sessionId?: string;
  /** The delegating tool execution; all children of a batch share it. */
  toolCallId?: string;
  title: string;
  goal: string;
  /** Terminal state; defaults to a successful `end_turn`. */
  settle?: 'end_turn' | 'error';
  /** Reasoning deltas, accumulated under stable block ids. */
  reasoning?: Array<{ id: string; content: string }>;
  /** Cumulative assistant text under one id, as core emits it. */
  text?: string[];
  /** Tool-call messages attributed to the child session. */
  tools?: Message[];
  /** Flattened copies attributed to the parent, marked with the child id. */
  parentCopies?: Message[];
  /** A permission request issued on the child session. */
  request?: Omit<
    UserInputRequest<ToolSelectionOption>,
    'channelId' | 'sessionId'
  >;
  /** The child stays running until the turn is cancelled, then reports its
   *  terminal state asynchronously — like a real sub-agent whose loop unwinds
   *  after the abort. */
  hangsUntilCancel?: boolean;
  /** The answers the client returned for `request`, in order. */
  answers?: SelectedInputOption<ToolSelectionOption>[];
}

interface FakeAgentProps {
  signal: AbortSignal;
  cwd: string;
  sessionId?: string;
  script?: string[];
  subagents?: FakeSubagent[];
  /** Parent-attributed delegate_task traffic, as today's flatten produces. */
  tools?: Message[];
}

class FakeAgent extends EventEmitter {
  readonly sessionId: string;
  readonly childAnswers: SelectedInputOption<ToolSelectionOption>[][] = [];
  private readonly _script: string[];
  private readonly _subagents: FakeSubagent[];
  private readonly _tools: Message[];
  private readonly _pendingChildSettles: Array<() => void> = [];

  constructor({
    signal,
    sessionId,
    script = [],
    subagents = [],
    tools = [],
  }: FakeAgentProps) {
    super();
    this.sessionId = sessionId ?? crypto.randomUUID();
    this._script = script;
    this._subagents = subagents;
    this._tools = tools;
    signal.addEventListener(
      'abort',
      () => this.emit(AgentEvents.TURN_INTERRUPTED),
      {
        once: true,
      }
    );
  }

  get model(): { id: string; label: string; contextWindow: number } {
    return { id: 'fake-model', label: 'Fake model', contextWindow: 1_000_000 };
  }

  get skills(): unknown[] {
    return [];
  }

  loadSkills(): Promise<boolean> {
    return Promise.resolve(true);
  }

  async submitMessage(): Promise<void> {
    this._tools.forEach(tool =>
      emitEvent(EventName.AGENT_MESSAGE, this.sessionId, tool)
    );
    for (const child of this._subagents) {
      if (child.hangsUntilCancel) {
        await this.runHangingSubagent(child);
      } else {
        await runFakeSubagent(this.sessionId, child);
      }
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

  interrupt(): void {
    this.emit(AgentEvents.TURN_INTERRUPTED);
  }

  cancelStreaming(): void {
    this._pendingChildSettles.splice(0).forEach(resolve => resolve());
    this.interrupt();
  }

  /** Announces the child, then blocks the turn on the cancel: the terminal
   *  event is emitted in a later macrotask, after the turn has already begun
   *  to finish — the race the forwarder's settle window covers. */
  private runHangingSubagent(child: FakeSubagent): Promise<void> {
    const childId = child.sessionId ?? crypto.randomUUID();
    const base = {
      sessionId: childId,
      parentSessionId: this.sessionId,
      toolCallId: child.toolCallId ?? 'delegate-call-1',
      title: child.title,
      description: child.goal,
    };
    emitEvent(EventName.SUBAGENT, { ...base, state: 'running' });
    return new Promise<void>(resolve => {
      this._pendingChildSettles.push(resolve);
    }).then(() => {
      setTimeout(
        () =>
          emitEvent(EventName.SUBAGENT, {
            ...base,
            state: 'idle',
            stopReason: 'cancelled',
          }),
        0
      );
    });
  }
}

async function runFakeSubagent(
  parentSessionId: string,
  child: FakeSubagent
): Promise<void> {
  const childId = child.sessionId ?? crypto.randomUUID();
  const toolCallId = child.toolCallId ?? 'delegate-call-1';
  const base = {
    sessionId: childId,
    parentSessionId,
    toolCallId,
    title: child.title,
    description: child.goal,
  };
  emitEvent(EventName.SUBAGENT, { ...base, state: 'running' });
  for (const delta of child.reasoning ?? []) {
    emitEvent(EventName.AGENT_REASONING_DELTA, childId, delta);
  }
  let text = '';
  const textId = crypto.randomUUID();
  for (const delta of child.text ?? []) {
    text += delta;
    emitEvent(EventName.AGENT_MESSAGE, childId, {
      type: MessageType.ASSISTANT,
      id: textId,
      content: text,
    });
  }
  child.tools?.forEach(message =>
    emitEvent(EventName.AGENT_MESSAGE, childId, message)
  );
  child.parentCopies?.forEach(message =>
    emitEvent(EventName.AGENT_MESSAGE, parentSessionId, message)
  );
  if (child.request) {
    await requestUserInput({
      ...child.request,
      session: { sessionId: childId },
      cancellable: true,
    })
      .then(answer => {
        (child.answers ??= []).push(...answer);
      })
      .catch(() => undefined);
  }
  emitEvent(EventName.SUBAGENT, {
    ...base,
    state: 'idle',
    stopReason: child.settle === 'error' ? 'error' : 'end_turn',
  });
}

interface Harness {
  agent: ClientContext;
  updates: SessionNotification[];
  permissionRequests: RequestPermissionRequest[];
  fakes: FakeAgent[];
  close: () => void;
}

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

const CANCELLED_PERMISSION: RequestPermissionResponse = {
  outcome: { outcome: 'cancelled' },
};

function makeHarness(
  configureFake: (props: FakeAgentProps) => FakeAgentProps = fake => ({
    ...fake,
    script: ['done'],
  }),
  answerPermission: (
    request: RequestPermissionRequest
  ) => RequestPermissionResponse = () => CANCELLED_PERMISSION
): Harness {
  const fakes: FakeAgent[] = [];
  const acp = new ACP({
    agentFactory: factoryProps => {
      const fake = new FakeAgent({
        ...factoryProps,
        ...configureFake(factoryProps),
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
  const permissionRequests: RequestPermissionRequest[] = [];
  clientApp.onRequest('session/request_permission', ctx => {
    permissionRequests.push(ctx.params);
    return answerPermission(ctx.params);
  });

  const pipe = connectOverPipe(acp, clientApp);
  return {
    agent: pipe.agent,
    updates,
    permissionRequests,
    fakes,
    close: pipe.close,
  };
}

async function initialize(
  agent: ClientContext,
  clientCapabilities: Record<string, unknown> = {}
): Promise<void> {
  await agent.request('initialize', {
    protocolVersion: 1,
    clientInfo: { name: 'test-client', version: '1.0.0' },
    ...(Object.keys(clientCapabilities).length > 0
      ? { clientCapabilities }
      : {}),
  });
}

async function newSession(agent: ClientContext): Promise<string> {
  const response = await agent.request('session/new', {
    cwd: TEST_CWD,
    mcpServers: [],
  });
  return response.sessionId;
}

async function prompt(
  agent: ClientContext,
  sessionId: string
): Promise<unknown> {
  return agent.request('session/prompt', {
    sessionId,
    prompt: [{ type: 'text', text: 'hi' }],
  });
}

function subagentUpdatesOf(
  updates: SessionNotification[],
  sessionId: string
): Array<
  Extract<SessionNotification['update'], { sessionUpdate: 'subagent_update' }>
> {
  return updates
    .filter(
      (
        update
      ): update is SessionNotification & {
        update: Extract<
          SessionNotification['update'],
          { sessionUpdate: 'subagent_update' }
        >;
      } =>
        update.sessionId === sessionId &&
        update.update.sessionUpdate === 'subagent_update'
    )
    .map(update => update.update);
}

type ToolCallUpdate = Extract<
  SessionNotification['update'],
  { sessionUpdate: 'tool_call' | 'tool_call_update' }
>;

function toolUpdatesOf(updates: SessionNotification[]): ToolCallUpdate[] {
  return updates
    .map(update => update.update)
    .filter(
      (update): update is ToolCallUpdate =>
        update.sessionUpdate === 'tool_call' ||
        update.sessionUpdate === 'tool_call_update'
    );
}

function updatesOnSession(
  updates: SessionNotification[],
  sessionId: string
): SessionNotification[] {
  return updates.filter(update => update.sessionId === sessionId);
}

/** A tool-call lifecycle message as core emits it. */
function toolCallMessage(props: {
  id: string;
  content: string;
  loading: boolean;
  failure?: boolean;
  toolCallId?: string;
  childSessionId?: string;
}): ToolCallMessage {
  return {
    type: MessageType.TOOL_CALL,
    id: props.id,
    toolCallId: props.toolCallId ?? 'read_file',
    content: props.content,
    loading: props.loading,
    failure: props.failure,
    ...(props.childSessionId === undefined
      ? {}
      : { childSessionId: props.childSessionId }),
  };
}

const CHILD_TOOL_CALL = 'delegate-call-1';

function fakeChild(overrides: Partial<FakeSubagent> = {}): FakeSubagent {
  return {
    title: 'Research task',
    goal: 'find the answer',
    ...overrides,
  };
}

describe('ACP subagent child sessions (capable client)', () => {
  it('announces the child as running before its first update', async () => {
    const child = fakeChild({
      sessionId: 'child-1',
      tools: [
        toolCallMessage({
          id: 'child-call-1',
          content: 'reading file',
          loading: true,
        }),
      ],
    });
    const { agent, updates, close } = makeHarness(fake => ({
      ...fake,
      subagents: [child],
    }));
    await initialize(agent, { subagents: {} });
    const sessionId = await newSession(agent);

    await prompt(agent, sessionId);

    const subagentUpdates = subagentUpdatesOf(updates, sessionId);
    expect(subagentUpdates[0]).toEqual({
      sessionUpdate: 'subagent_update',
      sessionId: 'child-1',
      title: 'Research task',
      description: 'find the answer',
      state: { state: 'running' },
    });
    // The announcement precedes every child update on the connection.
    const firstChildIndex = updates.findIndex(
      update => update.sessionId === 'child-1' && 'toolCallId' in update.update
    );
    const announceIndex = updates.findIndex(
      update => update.update.sessionUpdate === 'subagent_update'
    );
    expect(announceIndex).toBeGreaterThanOrEqual(0);
    expect(announceIndex).toBeLessThan(firstChildIndex);
    close();
  });

  it('carries child tool calls on the child session id, not the parent', async () => {
    const child = fakeChild({
      sessionId: 'child-1',
      tools: [
        toolCallMessage({
          id: 'child-call-1',
          content: 'reading file',
          loading: true,
        }),
        toolCallMessage({
          id: 'child-call-1',
          content: '1 line read',
          loading: false,
        }),
      ],
    });
    const { agent, updates, close } = makeHarness(fake => ({
      ...fake,
      subagents: [child],
    }));
    await initialize(agent, { subagents: {} });
    const sessionId = await newSession(agent);

    await prompt(agent, sessionId);

    const childToolCalls = updatesOnSession(updates, 'child-1')
      .map(update => update.update)
      .filter(
        (update): update is ToolCallUpdate =>
          update.sessionUpdate === 'tool_call' ||
          update.sessionUpdate === 'tool_call_update'
      );
    expect(childToolCalls.map(update => update.toolCallId)).toEqual([
      'child-call-1',
      'child-call-1',
    ]);
    expect(childToolCalls[0]).toMatchObject({
      sessionUpdate: 'tool_call',
      name: 'Read file',
      kind: 'read',
      status: 'pending',
    });
    // Nothing but the delegation link touches the parent with child traffic:
    // the parent session carries no child tool call ids.
    const parentToolCallIds = toolUpdatesOf(
      updatesOnSession(updates, sessionId)
    ).map(update => update.toolCallId);
    expect(parentToolCallIds).not.toContain('child-call-1');
    close();
  });

  it('links the delegating tool call to its child sessions and completes it', async () => {
    const first = fakeChild({ sessionId: 'child-1', title: 'First' });
    const second = fakeChild({ sessionId: 'child-2', title: 'Second' });
    const { agent, updates, close } = makeHarness(fake => ({
      ...fake,
      subagents: [first, second],
    }));
    await initialize(agent, { subagents: {} });
    const sessionId = await newSession(agent);

    await prompt(agent, sessionId);

    const delegateCalls = toolUpdatesOf(updates).filter(
      update => update.toolCallId === CHILD_TOOL_CALL
    );
    expect(delegateCalls[0]).toMatchObject({
      sessionUpdate: 'tool_call',
      name: 'Delegate Task',
      kind: 'think',
      status: 'in_progress',
      content: [{ type: 'session', sessionId: 'child-1' }],
    });
    expect(delegateCalls.at(-1)).toMatchObject({
      sessionUpdate: 'tool_call_update',
      toolCallId: CHILD_TOOL_CALL,
      status: 'completed',
      content: [
        { type: 'session', sessionId: 'child-1' },
        { type: 'session', sessionId: 'child-2' },
      ],
    });
    close();
  });

  it('reports completion as idle with the stop reason, including errors', async () => {
    const { agent, updates, close } = makeHarness(fake => ({
      ...fake,
      subagents: [
        fakeChild({ sessionId: 'child-1', title: 'Fine' }),
        fakeChild({ sessionId: 'child-2', title: 'Broken', settle: 'error' }),
      ],
    }));
    await initialize(agent, { subagents: {} });
    const sessionId = await newSession(agent);

    await prompt(agent, sessionId);

    const subagentUpdates = subagentUpdatesOf(updates, sessionId);
    expect(
      subagentUpdates.filter(update => update.sessionId === 'child-1')
    ).toEqual([
      expect.objectContaining({
        sessionId: 'child-1',
        state: { state: 'running' },
      }),
      expect.objectContaining({
        sessionId: 'child-1',
        state: { state: 'idle', stopReason: 'end_turn' },
      }),
    ]);
    expect(
      subagentUpdates.filter(update => update.sessionId === 'child-2')
    ).toEqual([
      expect.objectContaining({
        sessionId: 'child-2',
        state: { state: 'running' },
      }),
      expect.objectContaining({
        sessionId: 'child-2',
        state: { state: 'idle', stopReason: 'error' },
      }),
    ]);
    close();
  });

  it('reports a cancelled child as idle when the turn is cancelled mid-delegation', async () => {
    const child = fakeChild({ sessionId: 'child-1', hangsUntilCancel: true });
    const { agent, updates, close } = makeHarness(fake => ({
      ...fake,
      subagents: [child],
    }));
    await initialize(agent, { subagents: {} });
    const sessionId = await newSession(agent);

    const promptResponse = prompt(agent, sessionId);
    await vi.waitFor(() =>
      expect(subagentUpdatesOf(updates, sessionId).length).toBe(1)
    );
    await agent.notify('session/cancel', { sessionId });
    const response = (await promptResponse) as { stopReason: string };

    expect(response.stopReason).toBe('cancelled');
    // The terminal update lands after the turn has finished unwinding.
    await vi.waitFor(() =>
      expect(subagentUpdatesOf(updates, sessionId)).toEqual([
        expect.objectContaining({
          sessionId: 'child-1',
          state: { state: 'running' },
        }),
        expect.objectContaining({
          sessionId: 'child-1',
          state: { state: 'idle', stopReason: 'cancelled' },
        }),
      ])
    );
    close();
  });

  it('does not duplicate flattened child copies that arrive on the parent session', async () => {
    const child = fakeChild({
      sessionId: 'child-1',
      tools: [
        toolCallMessage({
          id: 'child-call-1',
          content: 'child view',
          loading: true,
        }),
      ],
      parentCopies: [
        toolCallMessage({
          id: CHILD_TOOL_CALL,
          toolCallId: 'delegate_task',
          content: 'child view',
          loading: true,
          childSessionId: 'child-1',
        }),
      ],
    });
    const { agent, updates, close } = makeHarness(fake => ({
      ...fake,
      subagents: [child],
    }));
    await initialize(agent, { subagents: {} });
    const sessionId = await newSession(agent);

    await prompt(agent, sessionId);

    const parentToolCalls = toolUpdatesOf(updatesOnSession(updates, sessionId));
    // Only the delegation link exists on the parent; the flattened copy was
    // dropped in favour of the child session's own updates.
    expect(new Set(parentToolCalls.map(update => update.toolCallId))).toEqual(
      new Set([CHILD_TOOL_CALL])
    );
    expect(parentToolCalls.every(update => update.status !== 'pending')).toBe(
      true
    );
    close();
  });

  it('sends child text and thoughts on the child session', async () => {
    const child = fakeChild({
      sessionId: 'child-1',
      reasoning: [
        { id: 'r1', content: 'pondering' },
        { id: 'r1', content: 'pondering deeply' },
      ],
      text: ['Found', ' it'],
    });
    const { agent, updates, close } = makeHarness(fake => ({
      ...fake,
      script: [],
      subagents: [child],
    }));
    await initialize(agent, { subagents: {} });
    const sessionId = await newSession(agent);

    await prompt(agent, sessionId);

    const childUpdates = updatesOnSession(updates, 'child-1').map(
      update => update.update
    );
    expect(childUpdates).toEqual([
      expect.objectContaining({
        sessionUpdate: 'agent_thought_chunk',
        messageId: 'r1',
      }),
      expect.objectContaining({
        sessionUpdate: 'agent_thought_chunk',
        messageId: 'r1',
      }),
      expect.objectContaining({ sessionUpdate: 'agent_message_chunk' }),
      expect.objectContaining({ sessionUpdate: 'agent_message_chunk' }),
    ]);
    expect(
      childUpdates
        .filter(update => update.sessionUpdate === 'agent_thought_chunk')
        .map(update => ('content' in update ? update.content : undefined))
    ).toEqual([
      { type: 'text', text: 'pondering' },
      { type: 'text', text: ' deeply' },
    ]);
    close();
  });

  it('routes a child permission request to the child session and relays the answer', async () => {
    const child = fakeChild({
      sessionId: 'child-1',
      request: {
        title: 'Approval required',
        toolCallId: 'child-call-1',
        options: [
          { label: 'Approve', value: ToolSelectionOption.ALLOW },
          { label: 'Deny', value: ToolSelectionOption.DENY },
        ],
      },
    });
    const { agent, updates, permissionRequests, close } = makeHarness(
      fake => ({ ...fake, subagents: [child] }),
      () => ({ outcome: { outcome: 'selected', optionId: 'allow' } })
    );
    await initialize(agent, { subagents: {} });
    const sessionId = await newSession(agent);

    await prompt(agent, sessionId);

    expect(permissionRequests).toHaveLength(1);
    expect(permissionRequests[0]?.sessionId).toBe('child-1');
    expect(permissionRequests[0]?.toolCall).toEqual({
      toolCallId: 'child-call-1',
    });
    // The same client answered the child's request; core received the choice.
    expect(child.answers).toEqual([
      { label: 'Approve', value: ToolSelectionOption.ALLOW },
    ]);
    // The request was delivered on an announced child session.
    expect(
      subagentUpdatesOf(updates, sessionId).some(
        update => update.sessionId === 'child-1'
      )
    ).toBe(true);
    close();
  });

  it('keeps two parallel children independent, with no leaking into the parent', async () => {
    const first = fakeChild({
      sessionId: 'child-1',
      title: 'First',
      toolCallId: 'delegate-call-1',
      tools: [
        toolCallMessage({
          id: 'call-a',
          content: 'first working',
          loading: true,
        }),
      ],
    });
    const second = fakeChild({
      sessionId: 'child-2',
      title: 'Second',
      toolCallId: 'delegate-call-2',
      tools: [
        toolCallMessage({
          id: 'call-b',
          content: 'second working',
          loading: true,
        }),
      ],
    });
    const { agent, updates, close } = makeHarness(fake => ({
      ...fake,
      script: ['done'],
      subagents: [first, second],
    }));
    await initialize(agent, { subagents: {} });
    const sessionId = await newSession(agent);
    updates.length = 0;

    await prompt(agent, sessionId);

    const callA = toolUpdatesOf(updates).filter(
      update => update.toolCallId === 'call-a'
    );
    const callB = toolUpdatesOf(updates).filter(
      update => update.toolCallId === 'call-b'
    );
    expect(callA).toHaveLength(1);
    expect(callB).toHaveLength(1);
    const sessionOf = (toolCallId: string): string | undefined =>
      updates.find(
        notification =>
          'toolCallId' in notification.update &&
          notification.update.toolCallId === toolCallId
      )?.sessionId;
    expect(sessionOf('call-a')).toBe('child-1');
    expect(sessionOf('call-b')).toBe('child-2');
    // Neither child's tool call nor its content leaks into the parent.
    const parentUpdates = updatesOnSession(updates, sessionId).map(
      update => update.update
    );
    expect(
      parentUpdates
        .filter(
          update =>
            update.sessionUpdate !== 'subagent_update' &&
            update.sessionUpdate !== 'tool_call' &&
            update.sessionUpdate !== 'tool_call_update'
        )
        .map(update => update.sessionUpdate)
    ).toEqual(['agent_message_chunk']);
    close();
  });
});

describe('ACP subagents flatten fallback (incapable client)', () => {
  it('sends no subagent_update and keeps child output under the delegate tool call', async () => {
    const { agent, updates, close } = makeHarness(fake => ({
      ...fake,
      tools: [
        toolCallMessage({
          id: CHILD_TOOL_CALL,
          toolCallId: 'delegate_task',
          content: 'child reading file',
          loading: true,
        }),
        toolCallMessage({
          id: CHILD_TOOL_CALL,
          toolCallId: 'delegate_task',
          content: 'child finished',
          loading: false,
        }),
      ],
    }));
    await initialize(agent);
    const sessionId = await newSession(agent);

    await prompt(agent, sessionId);

    expect(subagentUpdatesOf(updates, sessionId)).toEqual([]);
    expect(toolUpdatesOf(updatesOnSession(updates, sessionId))).toEqual([
      {
        sessionUpdate: 'tool_call',
        toolCallId: CHILD_TOOL_CALL,
        name: 'Delegate Task',
        kind: 'think',
        title: 'child reading file',
        status: 'pending',
      },
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: CHILD_TOOL_CALL,
        status: 'completed',
        content: [
          {
            type: 'content',
            content: { type: 'text', text: 'child finished' },
          },
        ],
      },
    ]);
    close();
  });

  it('drops child-attributed traffic it cannot present', async () => {
    const { agent, updates, close } = makeHarness(fake => ({
      ...fake,
      script: [],
      subagents: [
        fakeChild({
          sessionId: 'child-1',
          tools: [
            toolCallMessage({
              id: 'child-call-1',
              content: 'child view',
              loading: true,
            }),
          ],
        }),
      ],
    }));
    await initialize(agent);
    const sessionId = await newSession(agent);
    updates.length = 0;

    await prompt(agent, sessionId);

    expect(updates).toEqual([]);
    close();
  });
});

import type { ToolSet } from 'ai';
import { MessageType, type ToolCallMessage } from '@eccentric-agent/utils';
import type { AgentBase } from './agent-base';
import type { NotifierChannel } from './events/notifier';
import {
  type AgentMessagePayload,
  type AgentReasoningDeltaEvent,
  EventName,
  eventOn,
  type SubagentState,
} from './events';
import type { ToolChannelParams } from './tools/tool-definition';
import {
  createAgent,
  makeSkill,
  mockStream,
  mockSuccessfulStream,
} from './__testutils__/agent-fixtures';
import { executeTool, makeTestTool } from './__testutils__/tool-fixtures';
import { Result } from '@eccentric-agent/utils';
import { describe, expect, it, vi } from 'vitest';
import { SkillInclusion } from './skills/model';
import { SubAgent } from './sub-agent';

const { streamTextMock } = vi.hoisted(() => ({ streamTextMock: vi.fn() }));

vi.mock('ai', async importOriginal => {
  const actual = await importOriginal<typeof import('ai')>();
  return { ...actual, streamText: streamTextMock };
});

const channel = {
  notify: () => {},
  addInterceptor: () => {},
  channelId: 'test-channel',
  session: { sessionId: 'parent-session' },
} as unknown as NotifierChannel<ToolChannelParams>;

function buildSubAgent(
  primary: AgentBase,
  skills?: string[],
  signal: AbortSignal = new AbortController().signal,
  callback: (data: Result<string, Error>) => void = () => {}
): SubAgent {
  return new SubAgent({
    goal: 'do the thing',
    callback,
    signal,
    channel,
    primaryAgent: primary,
    cwd: '/virtual/cwd',
    skills,
  });
}

describe('SubAgent system prompt', () => {
  it('embeds the full body of every requested skill', async () => {
    const primary = createAgent('/virtual/cwd');
    primary.loadSkill(
      makeSkill({
        name: 'tdd',
        content: 'Write the failing test first.',
        inclusion: SkillInclusion.AUTO,
      })
    );
    primary.loadSkill(
      makeSkill({
        name: 'git-behavior',
        content: 'Commit after every chunk of work.',
        inclusion: SkillInclusion.AUTO,
      })
    );

    const prompt = await buildSubAgent(primary, [
      'tdd',
      'git-behavior',
    ]).getSystemPrompt();

    expect(prompt).toContain('Write the failing test first.');
    expect(prompt).toContain('Commit after every chunk of work.');
  });

  it('omits the skills section when no skills were requested', async () => {
    const primary = createAgent('/virtual/cwd');
    primary.loadSkill(makeSkill({ name: 'tdd' }));

    const prompt = await buildSubAgent(primary).getSystemPrompt();

    expect(prompt).not.toContain('Content of tdd');
  });

  it('reports requested skills that the primary agent does not know', async () => {
    const prompt = await buildSubAgent(createAgent('/virtual/cwd'), [
      'does-not-exist',
    ]).getSystemPrompt();

    expect(prompt).toMatch(/does-not-exist/);
  });
});

function expectAbortedError(result: Result<string, Error>): Error {
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error('Expected the sub-agent to abort.');
  return result.error;
}

describe('SubAgent session identity', () => {
  it('gets a fresh session id of its own and records the parent session', () => {
    const primary = createAgent('/virtual/cwd');
    const sub = buildSubAgent(primary);

    expect(sub.sessionId).not.toBe('parent-session');
    expect(sub.sessionId).not.toBe(primary.sessionId);
    expect(sub.parentSessionId).toBe('parent-session');
  });
});

describe('SubAgent abort', () => {
  it('rejects with the abort error before any model step when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();

    const results: Result<string, Error>[] = [];
    const primary = createAgent('/virtual/cwd');
    buildSubAgent(primary, undefined, controller.signal, r =>
      results.push(r)
    ).start();

    await vi.waitFor(() => expect(results).toHaveLength(1));

    expect(expectAbortedError(results[0]!).message).toBe(
      'Sub-agent aborted before accomplishing its goal.'
    );
    expect(streamTextMock).not.toHaveBeenCalled();
  });

  it('passes the turn signal to streamText and settles as aborted when it fires mid-step', async () => {
    const controller = new AbortController();
    streamTextMock.mockImplementation(() =>
      neverEndingStream(controller.signal)
    );

    const results: Result<string, Error>[] = [];
    const primary = createAgent('/virtual/cwd');
    buildSubAgent(primary, undefined, controller.signal, r =>
      results.push(r)
    ).start();

    await vi.waitFor(() => expect(streamTextMock).toHaveBeenCalledTimes(1));
    const call = streamTextMock.mock.calls[0] as unknown as [
      { abortSignal: AbortSignal },
    ];
    expect(call[0].abortSignal).toBe(controller.signal);

    controller.abort();

    await vi.waitFor(() => expect(results).toHaveLength(1));
    expect(expectAbortedError(results[0]!).message).toBe(
      'Sub-agent aborted before accomplishing its goal.'
    );
  });
});

const DELEGATE_CHANNEL_ID = 'delegate-call-1';

/** A channel shaped like the delegating tool's, recording what is forwarded. */
function recordingDelegateChannel(): {
  channel: NotifierChannel<ToolChannelParams>;
  forwarded: ToolChannelParams[];
} {
  const forwarded: ToolChannelParams[] = [];
  const channel = {
    notify: (message: ToolChannelParams) => forwarded.push(message),
    channelId: DELEGATE_CHANNEL_ID,
    session: { sessionId: 'parent-session' },
  } as unknown as NotifierChannel<ToolChannelParams>;
  return { channel, forwarded };
}

/** A streamText result whose stream ends only when the signal aborts. */
function neverEndingStream(signal: AbortSignal): unknown {
  return {
    stream: {
      async *[Symbol.asyncIterator]() {
        await new Promise<void>(resolve =>
          signal.addEventListener('abort', () => resolve(), { once: true })
        );
      },
    },
  };
}

function collectBusMessages(): {
  messages: AgentMessagePayload[];
  off: () => void;
} {
  const messages: AgentMessagePayload[] = [];
  const off = eventOn(EventName.AGENT_MESSAGE, ({ detail }) =>
    messages.push(detail)
  );
  return { messages, off };
}

function collectSubagentStates(): {
  states: SubagentState[];
  off: () => void;
} {
  const states: SubagentState[] = [];
  const off = eventOn(EventName.SUBAGENT, ({ detail }) => states.push(detail));
  return { states, off };
}

function collectReasoningDeltas(): {
  deltas: Array<AgentReasoningDeltaEvent['detail']>;
  off: () => void;
} {
  const deltas: Array<AgentReasoningDeltaEvent['detail']> = [];
  const off = eventOn(EventName.AGENT_REASONING_DELTA, ({ detail }) =>
    deltas.push(detail)
  );
  return { deltas, off };
}

function toolsetOf(sub: SubAgent): ToolSet {
  return (sub as unknown as { _toolset: ToolSet })._toolset;
}

describe('SubAgent lifecycle announcements', () => {
  it('announces running on start and idle end_turn on success, linked to the delegating execution', async () => {
    const { states, off } = collectSubagentStates();
    const primary = createAgent('/virtual/cwd');
    const signal = new AbortController().signal;
    const sub = new SubAgent({
      goal: 'do the thing',
      title: 'Research task',
      callback: () => {},
      signal,
      channel: recordingDelegateChannel().channel,
      primaryAgent: primary,
      cwd: '/virtual/cwd',
    });
    streamTextMock
      .mockImplementationOnce(() => mockSuccessfulStream())
      .mockImplementationOnce(() => mockSuccessfulStream());
    sub.start();

    await executeTool(toolsetOf(sub), 'complete_goal');
    await vi.waitFor(() => expect(states).toHaveLength(2));

    expect(states).toEqual([
      {
        sessionId: sub.sessionId,
        parentSessionId: 'parent-session',
        toolCallId: DELEGATE_CHANNEL_ID,
        title: 'Research task',
        description: 'do the thing',
        state: 'running',
      },
      {
        sessionId: sub.sessionId,
        parentSessionId: 'parent-session',
        toolCallId: DELEGATE_CHANNEL_ID,
        title: 'Research task',
        description: 'do the thing',
        state: 'idle',
        stopReason: 'end_turn',
      },
    ]);
    off();
  });

  it('reports idle with the error stop reason when the loop never accomplishes the goal', async () => {
    const { states, off } = collectSubagentStates();
    const results: Result<string, Error>[] = [];
    const primary = createAgent('/virtual/cwd');
    const sub = buildSubAgent(primary, undefined, undefined, r =>
      results.push(r)
    );
    streamTextMock.mockImplementation(() => mockSuccessfulStream());
    sub.start();

    await vi.waitFor(() => expect(results).toHaveLength(1));
    expect(states.at(-1)).toMatchObject({
      sessionId: sub.sessionId,
      state: 'idle',
      stopReason: 'error',
    });
    off();
  });

  it('reports idle with the cancelled stop reason when aborted mid-run', async () => {
    const { states, off } = collectSubagentStates();
    const controller = new AbortController();
    const primary = createAgent('/virtual/cwd');
    const sub = buildSubAgent(primary, undefined, controller.signal);
    streamTextMock.mockImplementation(() =>
      neverEndingStream(controller.signal)
    );
    sub.start();
    await vi.waitFor(() => expect(streamTextMock).toHaveBeenCalled());

    controller.abort();
    await vi.waitFor(() => expect(states).toHaveLength(2));

    expect(states.at(-1)).toMatchObject({
      state: 'idle',
      stopReason: 'cancelled',
    });
    off();
  });
});

describe('SubAgent child traffic', () => {
  it('attributes tool-call notices to the child session and marks the flattened copies', async () => {
    const { messages, off } = collectBusMessages();
    const { channel, forwarded } = recordingDelegateChannel();
    const controller = new AbortController();
    const primary = createAgent('/virtual/cwd');
    const probe = makeTestTool({
      internalName: 'probe_tool',
      handle: ({ channel: toolChannel }) => {
        toolChannel.notify({ content: '  probe notice  ' });
        return Result.Ok({ data: { ok: true } });
      },
    });
    const sub = new SubAgent({
      goal: 'do the thing',
      callback: () => {},
      signal: controller.signal,
      channel,
      primaryAgent: primary,
      cwd: '/virtual/cwd',
      tools: [probe],
    });
    streamTextMock.mockImplementation(() =>
      neverEndingStream(controller.signal)
    );
    sub.start();

    await executeTool(toolsetOf(sub), 'probe_tool');
    controller.abort();

    const childMessages = messages.filter(
      ({ sessionId }) => sessionId === sub.sessionId
    );
    const notices = childMessages.map(
      ({ message }) => message as ToolCallMessage
    );
    expect(notices).toEqual([
      {
        type: MessageType.TOOL_CALL,
        id: expect.any(String),
        toolCallId: 'probe_tool',
        content: 'probe_tool input notice',
        loading: true,
        input: {},
      },
      {
        type: MessageType.TOOL_CALL,
        id: notices[0]!.id,
        toolCallId: 'probe_tool',
        content: 'probe_tool input notice',
        loading: true,
        input: {},
      },
      {
        type: MessageType.TOOL_CALL,
        id: notices[0]!.id,
        toolCallId: 'probe_tool',
        content: 'probe notice',
        input: {},
      },
      {
        type: MessageType.TOOL_CALL,
        id: notices[0]!.id,
        toolCallId: 'probe_tool',
        content: '→ probe_tool output notice',
        loading: false,
        input: {},
        output: { ok: true },
      },
    ]);

    // The delegating channel receives the tool's full lifecycle — its own
    // notices and the ones the executor emits — marked with the child session
    // so flattened consumers can deduplicate.
    expect(forwarded).toEqual([
      {
        content: 'probe_tool input notice',
        loading: true,
        childSessionId: sub.sessionId,
      },
      {
        content: 'probe_tool input notice',
        loading: true,
        childSessionId: sub.sessionId,
      },
      {
        content: '  probe notice  ',
        childSessionId: sub.sessionId,
      },
      {
        content: '→ probe_tool output notice',
        loading: false,
        output: { ok: true },
        childSessionId: sub.sessionId,
      },
    ]);
    off();
  });

  it('streams its text as child-attributed assistant messages', async () => {
    const { messages, off } = collectBusMessages();
    const controller = new AbortController();
    const primary = createAgent('/virtual/cwd');
    const sub = buildSubAgent(primary, undefined, controller.signal);
    streamTextMock
      .mockImplementationOnce(() =>
        mockStream([
          { type: 'text-start', id: 't1' },
          { type: 'text-delta', id: 't1', text: 'Hello' },
          { type: 'text-delta', id: 't1', text: ' world' },
        ] as never)
      )
      .mockImplementation(() => neverEndingStream(controller.signal));
    sub.start();

    await vi.waitFor(() => expect(messages.length).toBeGreaterThan(0));
    controller.abort();

    const text = messages.filter(
      ({ sessionId, message }) =>
        sessionId === sub.sessionId && message.type === MessageType.ASSISTANT
    );
    expect(text.map(({ message }) => message.content)).toEqual([
      'Hello',
      'Hello world',
    ]);
    expect(new Set(text.map(({ message }) => message.id))).toHaveLength(1);
    off();
  });

  it('streams its reasoning as child-attributed global deltas', async () => {
    const { deltas, off } = collectReasoningDeltas();
    const controller = new AbortController();
    const primary = createAgent('/virtual/cwd');
    const sub = buildSubAgent(primary, undefined, controller.signal);
    streamTextMock
      .mockImplementationOnce(() =>
        mockStream([
          { type: 'reasoning-start', id: 'r1' },
          { type: 'reasoning-delta', id: 'r1', text: 'thinking' },
          { type: 'reasoning-delta', id: 'r1', text: ' harder' },
        ] as never)
      )
      .mockImplementation(() => neverEndingStream(controller.signal));
    sub.start();

    await vi.waitFor(() => expect(deltas.length).toBeGreaterThan(0));
    controller.abort();

    expect(deltas).toEqual([
      { sessionId: sub.sessionId, id: expect.any(String), content: 'thinking' },
      {
        sessionId: sub.sessionId,
        id: deltas[0]!.id,
        content: 'thinking harder',
      },
    ]);
    off();
  });
});

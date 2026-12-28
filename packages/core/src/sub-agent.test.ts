import type { ToolSet } from 'ai';
import {
  MessageType,
  optional,
  Result,
  type ToolCallMessage,
} from '@eccentric-agent/utils';
import type { AbstractAgent } from './agent-base';
import type { NotifierChannel } from './events/notifier';
import {
  type AgentMessagePayload,
  type AgentReasoningDeltaEvent,
  EventName,
  eventOn,
  type SubagentStateChangeEventDetails,
} from './events';
import type { ToolChannelParams, ToolHostContext } from './tools/common';
import {
  createAgent,
  makeSkill,
  mockStream,
  mockSuccessfulStream,
  executeTool,
  makeTestTool,
  mockNotifierChannel,
} from './__testutils__';
import { describe, expect, it, vi } from 'vitest';
import { SkillInclusion } from './skills/model';
import { SubAgent } from './sub-agent';

const { streamTextMock } = vi.hoisted(() => ({ streamTextMock: vi.fn() }));

vi.mock('ai', async importOriginal => {
  const actual = await importOriginal<typeof import('ai')>();
  return { ...actual, streamText: streamTextMock };
});

const channel = mockNotifierChannel<ToolChannelParams>({
  channelId: 'test-channel',
});

function testHostContext(parent: AbstractAgent): ToolHostContext {
  return {
    sessionId: parent.session.id,
    lifetimeSignal: new AbortController().signal,
    mcpServers: [],
    getActiveLspServer: () => optional(),
    activateLspServer: () => Promise.resolve(),
    requestInput: () => Promise.reject(new Error('no input during tests')),
  };
}

function buildSubAgent(
  parent: AbstractAgent,
  skills?: string[],
  signal: AbortSignal = new AbortController().signal
): SubAgent {
  return new SubAgent({
    goal: 'do the thing',
    title: 'Task',
    signal,
    channel,
    parent,
    host: testHostContext(parent),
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
  expect.assert(!result.ok, 'Expected the sub-agent to abort.');
  return result.error;
}

describe('SubAgent session identity', () => {
  it('gets a fresh session id of its own and records the parent session', () => {
    const primary = createAgent('/virtual/cwd');
    const sub = buildSubAgent(primary);

    expect(sub.session.id).not.toBe(primary.session.id);
    expect(sub.parentSessionId).toBe(primary.session.id);
  });
});

describe('SubAgent abort', () => {
  it('settles with the abort error before any model step when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();

    const primary = createAgent('/virtual/cwd');
    const result = await buildSubAgent(
      primary,
      undefined,
      controller.signal
    ).run();

    expect(expectAbortedError(result).message).toBe(
      'Sub-agent aborted before accomplishing its goal.'
    );
    expect(streamTextMock).not.toHaveBeenCalled();
  });

  it('passes the turn signal to streamText and settles as aborted when it fires mid-step', async () => {
    const controller = new AbortController();
    streamTextMock.mockImplementation(() =>
      neverEndingStream(controller.signal)
    );

    const primary = createAgent('/virtual/cwd');
    const pending = buildSubAgent(primary, undefined, controller.signal).run();

    await vi.waitFor(() => expect(streamTextMock).toHaveBeenCalledTimes(1));
    const call = streamTextMock.mock.calls[0] as unknown as [
      { abortSignal: AbortSignal },
    ];
    expect(call[0].abortSignal).toBe(controller.signal);

    controller.abort();

    expect(expectAbortedError(await pending).message).toBe(
      'Sub-agent aborted before accomplishing its goal.'
    );
  });
});

const DELEGATE_CHANNEL_ID = 'delegate-call-1';

/** A channel shaped like the delegating tool's, recording what reaches it. */
function recordingDelegateChannel(): {
  channel: NotifierChannel<ToolChannelParams>;
  forwarded: ToolChannelParams[];
} {
  const forwarded: ToolChannelParams[] = [];
  const channel = mockNotifierChannel<ToolChannelParams>({
    channelId: DELEGATE_CHANNEL_ID,
    notifier: (message: ToolChannelParams) => forwarded.push(message),
  });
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
  states: SubagentStateChangeEventDetails[];
  off: () => void;
} {
  const states: SubagentStateChangeEventDetails[] = [];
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
      signal,
      channel: recordingDelegateChannel().channel,
      parent: primary,
      host: testHostContext(primary),
      cwd: '/virtual/cwd',
    });
    streamTextMock
      .mockImplementationOnce(() => mockSuccessfulStream())
      .mockImplementationOnce(() => mockSuccessfulStream());
    void sub.run();

    await executeTool(toolsetOf(sub), 'complete_goal');
    await vi.waitFor(() => expect(states).toHaveLength(2));

    expect(states).toEqual([
      {
        sessionId: sub.session.id,
        parentSessionId: primary.session.id,
        toolCallId: DELEGATE_CHANNEL_ID,
        title: 'Research task',
        description: 'do the thing',
        state: 'running',
      },
      {
        sessionId: sub.session.id,
        parentSessionId: primary.session.id,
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
    const primary = createAgent('/virtual/cwd');
    const sub = buildSubAgent(primary);
    streamTextMock.mockImplementation(() => mockSuccessfulStream());

    const result = await sub.run();

    expect(result.ok).toBe(false);
    expect(states.at(-1)).toMatchObject({
      sessionId: sub.session.id,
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
    void sub.run();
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
  it('attributes tool-call notices to the child session only', async () => {
    const { messages, off } = collectBusMessages();
    const { channel, forwarded } = recordingDelegateChannel();
    const controller = new AbortController();
    const primary = createAgent('/virtual/cwd');
    const probe = makeTestTool({
      internalName: 'probe_tool',
      handle: ({ toolContext }) => {
        toolContext.channel.notify({ content: '  probe notice  ' });
        return Result.Ok({ data: { ok: true } });
      },
    });
    const sub = new SubAgent({
      goal: 'do the thing',
      title: 'Task',
      signal: controller.signal,
      channel,
      parent: primary,
      host: testHostContext(primary),
      cwd: '/virtual/cwd',
      tools: [probe],
    });
    streamTextMock.mockImplementation(() =>
      neverEndingStream(controller.signal)
    );
    void sub.run();

    await executeTool(toolsetOf(sub), 'probe_tool');
    controller.abort();

    const childMessages = messages.filter(
      ({ sessionId }) => sessionId === sub.session.id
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

    // The delegating channel receives nothing: tool traffic stays on the
    // child session, so it never surfaces in the parent's chat window.
    expect(forwarded).toEqual([]);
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
    void sub.run();

    await vi.waitFor(() => expect(messages.length).toBeGreaterThan(0));
    controller.abort();

    const text = messages.filter(
      ({ sessionId, message }) =>
        sessionId === sub.session.id && message.type === MessageType.ASSISTANT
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
    void sub.run();

    await vi.waitFor(() => expect(deltas.length).toBeGreaterThan(0));
    controller.abort();

    expect(deltas).toEqual([
      {
        sessionId: sub.session.id,
        id: expect.any(String),
        content: 'thinking',
      },
      {
        sessionId: sub.session.id,
        id: deltas[0]!.id,
        content: 'thinking harder',
      },
    ]);
    off();
  });
});

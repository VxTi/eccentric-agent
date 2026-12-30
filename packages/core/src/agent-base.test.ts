import type { ModelMessage } from 'ai';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as ai from 'ai';
import {
  type GenericMessage,
  type Message,
  MessageType,
  unwrapOptional,
} from '@eccentric-agent/utils';
import {
  mockSuccessfulStream,
  mockStream,
  createAgent,
  makeSkill,
  mockAgent,
  makeSkillResponse,
  mockAgentInstance,
  mockModelDefinition,
} from './__testutils__/agent-fixtures';
import { type Agent } from './agent';
import {
  AgentEvents,
  type AgentConfigMap,
  ConfigKey,
  HookType,
  StatusFlag,
  type IAgent,
} from './agent-base';
import { AgentInstanceEvent } from './agent-instance';
import type { ContextStore } from './context-store';
import { type AgentSkill, SkillInclusion } from './skills/model';
import { type StreamMessageDelta } from './stream-blocks';
import { constructSystemPrompt } from './system-prompt';

const streamTextMock = vi.spyOn(ai, 'streamText');
const generateTextMock = vi.hoisted(() => vi.fn());
const discoverSkillFilesMock = vi.hoisted(() => vi.fn());

vi.mock('./inference', async importOriginal => ({
  ...(await importOriginal<typeof import('./inference')>()),
  generateText: generateTextMock,
}));

vi.mock('./skills/discovery', () => ({
  discoverSkillFiles: discoverSkillFilesMock,
}));

let promptCounter = 0;
vi.mock('./system-prompt', async importOriginal => ({
  ...(await importOriginal<typeof import('./system-prompt')>()),
  constructSystemPrompt: vi.fn(() =>
    Promise.resolve(`system prompt #${++promptCounter}`)
  ),
}));

function systemPromptOfCall(callIndex: number): string {
  const [request] = streamTextMock.mock.calls[callIndex] as [
    { messages: { role: string; content: string }[] },
  ];
  return request.messages[0]?.content ?? '';
}

function userTextsOfCall(callIndex: number): string[] {
  const [request] = streamTextMock.mock.calls[callIndex] as [
    { messages: ModelMessage[] },
  ];
  return request.messages
    .filter(message => message.role === 'user')
    .map(message => message.content)
    .filter((content): content is string => typeof content === 'string');
}

function countUserTextsContaining(callIndex: number, text: string): number {
  return userTextsOfCall(callIndex).filter(content => content.includes(text))
    .length;
}

interface PrepareStepConfig {
  prepareStep?: (props: { messages: ModelMessage[] }) => {
    messages: ModelMessage[];
  };
}

function prepareStepOfCall(
  callIndex: number
): NonNullable<PrepareStepConfig['prepareStep']> {
  const [config] = streamTextMock.mock.calls[callIndex] as [PrepareStepConfig];
  if (!config.prepareStep) {
    throw new Error(`streamText call #${callIndex} has no prepareStep`);
  }
  return config.prepareStep;
}

type SkillDeliveryInternals = {
  appendResponseToContext: (messages: ModelMessage[]) => void;
  appendPendingSkills: (messages: ModelMessage[]) => ModelMessage[];
  updateSkillsInContext: () => void;
};

function skillDeliveryOf(agent: IAgent): SkillDeliveryInternals {
  return agent as unknown as SkillDeliveryInternals;
}

function contextOf(agent: Agent): ContextStore {
  return (agent as unknown as { _context: ContextStore })._context;
}

function stubMcpRegistryInitialize(
  instance: ReturnType<typeof mockAgentInstance>
): void {
  (instance as unknown as { mcpRegistry: unknown }).mcpRegistry = {
    initialize: vi.fn().mockResolvedValue({ failures: [] }),
  };
}

/** Mirrors the `SYSTEM_PROMPT_INITIALIZATION` hook the `AgentInstance`
 *  registers, so the prompt-caching behaviour of the agent itself is
 *  testable without spinning up the whole instance. */
function createPromptedAgent(): Agent {
  const agent = createAgent();
  agent.registerHook(HookType.SYSTEM_PROMPT_INITIALIZATION, () =>
    constructSystemPrompt({
      mcpServers: [],
      cwd: agent.cwd,
      gitIgnore: new Set(),
      skills: agent.skills,
      memories: agent.memory.memories,
    })
  );
  return agent;
}

afterEach(() => {
  streamTextMock.mockReset();
  generateTextMock.mockReset();
  discoverSkillFilesMock.mockReset();
  promptCounter = 0;
});

describe('Agent.compact', () => {
  it('replaces the conversation history with a single compaction notice carrying the summary', async () => {
    generateTextMock.mockResolvedValue({ summary: 'The user wants a pony.' });
    const agent = createAgent();
    contextOf(agent).appendUserMessage('hello');

    await agent.compact();

    const messages = contextOf(agent).messages;
    const [notice] = messages;
    expect(messages).toHaveLength(1);
    expect(notice?.role).toBe('user');
    expect(notice?.content).toContain('The user wants a pony.');
  });

  it('sets and clears the compacting status flag around the summarization', async () => {
    generateTextMock.mockResolvedValue({ summary: 'summary' });
    const agent = createAgent();

    const pending = agent.compact();
    expect(agent.status.has(StatusFlag.COMPACTING_CONTEXT)).toBe(true);
    await pending;

    expect(agent.status.has(StatusFlag.COMPACTING_CONTEXT)).toBe(false);
  });

  it('reports the failure and flags it when summarization rejects', async () => {
    generateTextMock.mockRejectedValue(new Error('summarizer down'));
    const agent = createAgent();
    const deltas: Message[] = [];
    agent.on(AgentEvents.MESSAGE, message => deltas.push(message));

    await agent.compact();

    expect(agent.status.has(StatusFlag.COMPACTING_CONTEXT_FAILED)).toBe(true);
    expect(agent.status.has(StatusFlag.COMPACTING_CONTEXT)).toBe(false);
    const failure = deltas.find(
      (message): message is GenericMessage =>
        message.type === MessageType.GENERIC && message.failure === true
    );
    expect(failure?.content).toContain('Context compaction failed');
  });

  it('notifies the user that the conversation was summarized', async () => {
    generateTextMock.mockResolvedValue({ summary: 'summary' });
    const agent = createAgent();
    const deltas: Message[] = [];
    agent.on(AgentEvents.MESSAGE, message => deltas.push(message));

    await agent.compact();

    expect(deltas.some(msg => msg.content?.includes('summarized'))).toBe(true);
  });
});

describe('AgentBase.set model', () => {
  it('stores the model and emits a single config-change for it', () => {
    const agent = mockAgent();
    const model = mockModelDefinition({
      id: 'second-model',
      label: 'Second Model',
    });
    const changes: { key: ConfigKey; value: AgentConfigMap[ConfigKey] }[] = [];
    agent.on(AgentEvents.CONFIG_CHANGE, (key, value) =>
      changes.push({ key, value })
    );

    agent.model = model;

    expect(changes).toEqual([{ key: ConfigKey.MODEL, value: model }]);
    expect(agent.model).toBe(model);
  });
});

describe('AgentBase.loadSkill', () => {
  it('seeds every loaded skill as inactive until it is activated', () => {
    const agent = mockAgent();
    agent.loadSkill(
      makeSkill({ name: 'builtin', inclusion: SkillInclusion.ALWAYS })
    );
    agent.loadSkill(
      makeSkill({ name: 'ondemand', inclusion: SkillInclusion.AUTO })
    );

    const builtin = agent.getSkillByName('builtin');
    expect(builtin.hasValue()).toBe(true);
    expect(unwrapOptional(builtin).active).toBe(false);
    const ondemand = agent.getSkillByName('ondemand');
    expect(ondemand.hasValue()).toBe(true);
    expect(unwrapOptional(ondemand).active).toBe(false);
  });

  it('emits the stored stateful skill, not the raw input', () => {
    const agent = mockAgent();
    const loaded: AgentSkill[] = [];
    agent.on(AgentEvents.SKILL_LOADED, skill => loaded.push(skill));

    agent.loadSkill(makeSkill({ name: 'tdd' }));

    expect(loaded[0]).toMatchObject({ name: 'tdd', active: false });
  });
});

describe('AgentBase.loadSkills', () => {
  it('sets the error flag without leaving the loading flag stuck', async () => {
    discoverSkillFilesMock.mockRejectedValue(
      new Error('skill discovery failed')
    );
    const agent = createAgent(); // must use real impl

    const loaded = await agent.loadSkills();

    expect(loaded).toBe(false);
    expect(agent.status.has(StatusFlag.ERROR_LOADING_SKILLS)).toBe(true);
    expect(agent.status.has(StatusFlag.LOADING_SKILLS)).toBe(false);
  });
});

describe('AgentBase.activateSkill', () => {
  it('marks the stored skill active and emits skill-activated', () => {
    const agent = mockAgent();
    agent.loadSkill(makeSkill({ name: 'tdd', inclusion: SkillInclusion.AUTO }));
    const events: string[] = [];
    agent.on(AgentEvents.SKILL_ACTIVATED, skill => events.push(skill.name));

    agent.activateSkill('tdd');

    const tdd = agent.getSkillByName('tdd');
    expect(tdd.hasValue()).toBe(true);
    expect(unwrapOptional(tdd).active).toBe(true);
    expect(events).toEqual(['tdd']);
  });

  it('throws for a skill that was never loaded', () => {
    const agent = mockAgent();

    expect(() => agent.activateSkill('missing')).toThrow('missing');
  });
});

describe('AgentBase.deactivateSkill', () => {
  it('marks the stored skill inactive and emits skill-deactivated', () => {
    const agent = mockAgent();
    agent.loadSkill(makeSkill({ name: 'tdd', inclusion: SkillInclusion.AUTO }));
    agent.activateSkill('tdd');
    const events: string[] = [];
    agent.on(AgentEvents.SKILL_DEACTIVATED, skill => events.push(skill.name));

    agent.deactivateSkill('tdd');

    const tdd = agent.getSkillByName('tdd');
    expect(tdd.hasValue()).toBe(true);
    expect(unwrapOptional(tdd).active).toBe(false);
    expect(events).toEqual(['tdd']);
  });

  it('deactivates an activated always-included skill', () => {
    const agent = mockAgent();
    agent.loadSkill(
      makeSkill({ name: 'builtin', inclusion: SkillInclusion.ALWAYS })
    );
    agent.activateSkill('builtin');

    agent.deactivateSkill('builtin');

    const builtin = agent.getSkillByName('builtin');
    expect(builtin.hasValue()).toBe(true);
    expect(unwrapOptional(builtin).active).toBe(false);
  });

  it('throws for a skill that was never loaded', () => {
    const agent = mockAgent();

    expect(() => agent.deactivateSkill('missing')).toThrow('missing');
  });
});

describe('Agent streaming status', () => {
  it('clears a previous streaming error when a new turn starts', async () => {
    streamTextMock.mockRejectedValueOnce(new Error('provider down'));
    streamTextMock.mockImplementationOnce(() => mockSuccessfulStream());
    const agent = createAgent();

    await agent.submitMessage('first');
    expect(agent.status.has(StatusFlag.ERROR_STREAMING)).toBe(true);

    await agent.submitMessage('second');

    expect(agent.status.has(StatusFlag.ERROR_STREAMING)).toBe(false);
    expect(agent.status.has(StatusFlag.STREAMING)).toBe(false);
  });

  it('does not report an error when the turn is cancelled', async () => {
    streamTextMock.mockRejectedValueOnce(new Error('aborted'));
    const agent = mockAgent();

    const turn = agent.submitMessage('hello');
    agent.interrupt();
    await turn;

    expect(agent.status.has(StatusFlag.ERROR_STREAMING)).toBe(false);
    expect(agent.status.has(StatusFlag.STREAMING)).toBe(false);
  });

  it('reports an error when a turn fails without cancellation', async () => {
    streamTextMock.mockRejectedValueOnce(new Error('provider down'));
    const agent = createAgent();

    await agent.submitMessage('hello');

    expect(agent.status.has(StatusFlag.ERROR_STREAMING)).toBe(true);
    expect(agent.status.has(StatusFlag.STREAMING)).toBe(false);
  });

  it('keeps the streaming flag while the context compacts after a turn', async () => {
    streamTextMock.mockImplementationOnce(() => mockSuccessfulStream());
    const agent = createAgent();
    (agent as unknown as { _contextCompactor: unknown })._contextCompactor = {
      isThresholdExceeded: () => true,
      summarize: () => Promise.resolve('summary'),
    };
    let streamingWhileCompacting: boolean | undefined;
    agent.status.onFlagChange(flags => {
      if ((flags & StatusFlag.COMPACTING_CONTEXT) !== 0) {
        streamingWhileCompacting = (flags & StatusFlag.STREAMING) !== 0;
      }
    });

    await agent.submitMessage('hello');

    expect(streamingWhileCompacting).toBe(true);
    expect(agent.status.has(StatusFlag.STREAMING)).toBe(false);
  });
});

describe('Agent interrupted turns', () => {
  const finishedStepResponse: ModelMessage[] = [
    {
      role: 'assistant',
      content: [
        {
          type: 'tool-call',
          toolCallId: 'call-1',
          toolName: 'read_file',
          input: { filePath: 'a.ts' },
        },
      ],
    },
    {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: 'call-1',
          toolName: 'read_file',
          output: {
            type: 'json',
            value: { ok: true, data: { filePath: 'a.ts', content: 'body' } },
          },
        },
      ],
    },
  ];

  /** Streams a turn that completes one tool step, then parks mid-text until
   *  `resume` is called — mirroring the SDK, whose `steps` promise rejects
   *  once the signal has aborted. */
  function mockInterruptedTurn(stepResponse: ModelMessage[]): {
    whenParked: Promise<void>;
    resume: () => void;
  } {
    let resumeStream = (): void => {};
    const whenParked = new Promise<void>(resolve => {
      streamTextMock.mockImplementationOnce(options => {
        options.onStepEnd?.({
          usage: { inputTokens: 10, outputTokens: 10 },
          response: { messages: stepResponse },
        } as never);
        const steps = Promise.reject(new Error('aborted'));
        steps.catch(() => {});
        return {
          stream: {
            async *[Symbol.asyncIterator]() {
              yield { type: 'text-start', id: 't1' };
              yield { type: 'text-delta', id: 't1', text: 'still streaming' };
              await new Promise<void>(gate => {
                resumeStream = gate;
                resolve();
              });
              yield { type: 'text-end', id: 't1' };
            },
          },
          steps,
          finalStep: new Promise(() => {}),
        } as never;
      });
    });

    return { whenParked, resume: () => resumeStream() };
  }

  it('commits finished steps with their tool results when the turn is cancelled', async () => {
    const { whenParked, resume } = mockInterruptedTurn(finishedStepResponse);
    const agent = createAgent();

    const turn = agent.submitMessage('read a.ts');
    await whenParked;
    agent.interrupt();
    resume();
    await turn;

    expect(contextOf(agent).messages).toEqual([
      { role: 'user', content: 'read a.ts' },
      ...finishedStepResponse,
    ]);
    expect(agent.status.has(StatusFlag.STREAMING)).toBe(false);
  });

  it('discards text that was still streaming when the turn was cancelled', async () => {
    const { whenParked, resume } = mockInterruptedTurn(finishedStepResponse);
    const agent = createAgent();

    const turn = agent.submitMessage('read a.ts');
    await whenParked;
    agent.interrupt();
    resume();
    await turn;

    expect(JSON.stringify(contextOf(agent).messages)).not.toContain(
      'still streaming'
    );
  });
});

describe('Agent reasoning stream', () => {
  it('forwards reasoning text as accumulated deltas under a stable block id', async () => {
    streamTextMock.mockImplementationOnce(() =>
      mockStream([
        { type: 'reasoning-start', id: 'r1' },
        { type: 'reasoning-delta', id: 'r1', text: 'Weighing ' },
        { type: 'reasoning-delta', id: 'r1', text: 'options' },
        { type: 'reasoning-end', id: 'r1' },
        { type: 'text-start', id: 't1' },
        { type: 'text-delta', id: 't1', text: 'Answer' },
        { type: 'text-end', id: 't1' },
      ])
    );
    const agent = createAgent();
    const deltas: StreamMessageDelta[] = [];
    agent.on(AgentEvents.REASONING_DELTA, delta => deltas.push(delta));

    await agent.submitMessage('hello');

    expect(deltas).toHaveLength(2);
    const [first, second] = deltas;
    expect(first?.id).not.toBe('r1');
    expect(first?.content).toBe('Weighing ');
    expect(second?.id).toBe(first?.id);
    expect(second?.content).toBe('Weighing options');
  });

  it('assigns a fresh stable id to every reasoning block', async () => {
    streamTextMock.mockImplementationOnce(() =>
      mockStream([
        { type: 'reasoning-start', id: 'r1' },
        { type: 'reasoning-delta', id: 'r1', text: 'first block' },
        { type: 'reasoning-end', id: 'r1' },
        { type: 'reasoning-start', id: 'r2' },
        { type: 'reasoning-delta', id: 'r2', text: 'second block' },
        { type: 'reasoning-end', id: 'r2' },
      ])
    );
    const agent = createAgent();
    const deltas: StreamMessageDelta[] = [];
    agent.on(AgentEvents.REASONING_DELTA, delta => deltas.push(delta));

    await agent.submitMessage('hello');

    expect(deltas).toHaveLength(2);
    expect(deltas[0]?.content).toBe('first block');
    expect(deltas[1]?.content).toBe('second block');
    expect(deltas[1]?.id).not.toBe(deltas[0]?.id);
  });

  it('keeps reasoning text out of the transcript, the context, and the next request', async () => {
    streamTextMock.mockImplementationOnce(() =>
      mockStream([
        { type: 'reasoning-start', id: 'r1' },
        { type: 'reasoning-delta', id: 'r1', text: 'secret plan text' },
        { type: 'reasoning-end', id: 'r1' },
      ])
    );
    streamTextMock.mockImplementation(() => mockSuccessfulStream());
    const agent = createAgent();
    const deltas: StreamMessageDelta[] = [];
    agent.on(AgentEvents.REASONING_DELTA, delta => deltas.push(delta));

    await agent.submitMessage('first turn');
    await agent.submitMessage('second turn');

    expect(deltas.map(delta => delta.content)).toEqual(['secret plan text']);
    expect(JSON.stringify(contextOf(agent).messages)).not.toContain(
      'secret plan text'
    );
    const [secondRequest] = streamTextMock.mock.calls[1] as [
      { messages: unknown[] },
    ];
    expect(JSON.stringify(secondRequest.messages)).not.toContain(
      'secret plan text'
    );
  });
});

describe('Agent system prompt invalidation', () => {
  it('rebuilds the system prompt when a skill is loaded after the first turn', async () => {
    streamTextMock.mockImplementation(() => mockSuccessfulStream());
    const agent = createPromptedAgent();
    agent.loadSkill(
      makeSkill({ name: 'first', inclusion: SkillInclusion.AUTO })
    );

    await agent.submitMessage('first turn');
    agent.loadSkill(
      makeSkill({ name: 'second', inclusion: SkillInclusion.AUTO })
    );
    await agent.submitMessage('second turn');

    expect(systemPromptOfCall(0)).toBe('system prompt #1');
    expect(systemPromptOfCall(1)).toBe('system prompt #2');
  });

  it('keeps the cached system prompt when no skill state changes between turns', async () => {
    streamTextMock.mockImplementation(() => mockSuccessfulStream());
    const agent = createPromptedAgent();

    await agent.submitMessage('first turn');
    await agent.submitMessage('second turn');

    expect(systemPromptOfCall(0)).toBe('system prompt #1');
    expect(systemPromptOfCall(1)).toBe('system prompt #1');
  });

  it('invalidates the cached system prompt when MCP servers finish loading', async () => {
    streamTextMock.mockImplementation(() => mockSuccessfulStream());
    const agent = createPromptedAgent();
    const instance = mockAgentInstance(agent);
    stubMcpRegistryInitialize(instance);

    await agent.submitMessage('first turn');
    expect(systemPromptOfCall(0)).toBe('system prompt #1');

    await instance.loadMcpServers();

    expect(await agent.getSystemPrompt()).toBe('system prompt #2');
    expect(agent.status.has(StatusFlag.LOADING_MCPS)).toBe(false);
    expect(agent.status.has(StatusFlag.ERROR_LOADING_MCPS)).toBe(false);
  });
});

describe('Agent skill state in the conversation history', () => {
  it('records a user-activated skill body once, before the next user message', async () => {
    streamTextMock.mockImplementation(() => mockSuccessfulStream());
    const agent = createAgent();
    agent.loadSkill(makeSkill({ name: 'tdd', inclusion: SkillInclusion.AUTO }));

    agent.activateSkill('tdd');
    await agent.submitMessage('first turn');
    await agent.submitMessage('second turn');
    await agent.submitMessage('third turn');

    expect(countUserTextsContaining(0, 'Content of tdd')).toBe(1);
    expect(countUserTextsContaining(2, 'Content of tdd')).toBe(1);
    expect(userTextsOfCall(0).at(-1)).toBe('first turn');
  });

  it('records a deactivation note once without repeating the skill body', async () => {
    streamTextMock.mockImplementation(() => mockSuccessfulStream());
    const agent = createAgent();
    agent.loadSkill(makeSkill({ name: 'tdd', inclusion: SkillInclusion.AUTO }));

    agent.activateSkill('tdd');
    await agent.submitMessage('first turn');
    agent.deactivateSkill('tdd');
    await agent.submitMessage('second turn');
    await agent.submitMessage('third turn');

    expect(countUserTextsContaining(2, 'Content of tdd')).toBe(1);
    expect(countUserTextsContaining(2, '`tdd` has been deactivated')).toBe(1);
  });

  it('delivers a use_skill skill body once, as a hidden user message', async () => {
    const skill = makeSkill({ name: 'tdd', inclusion: SkillInclusion.AUTO });
    const agent = createAgent();
    agent.loadSkill(skill);
    streamTextMock.mockImplementationOnce(() => {
      agent.activateSkill('tdd');
      return mockSuccessfulStream(makeSkillResponse(skill));
    });
    streamTextMock.mockImplementation(() => mockSuccessfulStream());

    await agent.submitMessage('first turn');
    await agent.submitMessage('second turn');

    expect(countUserTextsContaining(1, 'Content of tdd')).toBe(1);
    expect(userTextsOfCall(1).at(-1)).toBe('second turn');
  });

  it('appends the hidden skill body after the tool result in the stored history', async () => {
    const skill = makeSkill({ name: 'tdd', inclusion: SkillInclusion.AUTO });
    const agent = createAgent();
    agent.loadSkill(skill);
    streamTextMock.mockImplementationOnce(() => {
      agent.activateSkill('tdd');
      return mockSuccessfulStream(makeSkillResponse(skill));
    });

    await agent.submitMessage('first turn');

    const messages = contextOf(agent).messages;
    expect(messages).toHaveLength(4);
    const [, toolMessage, hiddenMessage] = messages.slice(1);
    expect(toolMessage?.role).toBe('tool');
    expect(hiddenMessage?.role).toBe('user');
    expect(hiddenMessage?.content).toContain('Content of tdd');
    expect(hiddenMessage?.content).toContain('<system-reminder>');
  });

  it('appends the pending skill body to the mid-turn model payload', async () => {
    const skill = makeSkill({ name: 'tdd', inclusion: SkillInclusion.AUTO });
    const agent = createAgent();
    agent.loadSkill(skill);
    streamTextMock.mockImplementation(() => mockSuccessfulStream());

    await agent.submitMessage('first turn');

    const prepareStep = prepareStepOfCall(0);
    agent.activateSkill('tdd');
    const midTurnMessages: ModelMessage[] = [
      { role: 'user', content: 'first turn' },
      ...makeSkillResponse(skill),
    ];
    const payload = prepareStep({ messages: midTurnMessages }).messages;
    const payloadUserTexts = payload
      .filter(message => message.role === 'user')
      .map(message => message.content)
      .filter((content): content is string => typeof content === 'string');

    expect(payloadUserTexts.at(-1)).toContain('Content of tdd');
    expect(midTurnMessages).toHaveLength(3);
  });

  it('delivers nothing once the skill body is recorded in the history', () => {
    const agent = mockAgent();
    const skill = makeSkill({ name: 'tdd' });
    agent.loadSkill(skill);
    const response = makeSkillResponse(skill);
    const delivery = skillDeliveryOf(agent);
    delivery.appendResponseToContext(response);

    const messages: ModelMessage[] = [
      { role: 'user', content: 'hello' },
      ...response,
    ];
    expect(delivery.appendPendingSkills(messages)).toBe(messages);
  });

  it('delivers nothing for a use_skill result naming an unloaded skill', () => {
    const agent = mockAgent();
    const messages: ModelMessage[] = [
      { role: 'user', content: 'hello' },
      ...makeSkillResponse(makeSkill({ name: 'ghost' })),
    ];

    expect(skillDeliveryOf(agent).appendPendingSkills(messages)).toBe(messages);
  });

  it('delivers the pending skill body once per turn, not on every step', () => {
    const agent = mockAgent();
    const skill = makeSkill({ name: 'tdd' });
    agent.loadSkill(skill);
    const response = makeSkillResponse(skill);
    const delivery = skillDeliveryOf(agent);
    const messages: ModelMessage[] = [
      { role: 'user', content: 'hello' },
      ...response,
    ];

    expect(delivery.appendPendingSkills(messages)).not.toBe(messages);
    expect(delivery.appendPendingSkills(messages)).toBe(messages);
  });

  it('delivers the body again in a later turn after an uncommitted delivery', () => {
    const agent = mockAgent();
    const skill = makeSkill({ name: 'tdd' });
    agent.loadSkill(skill);
    const response = makeSkillResponse(skill);
    const delivery = skillDeliveryOf(agent);
    const messages: ModelMessage[] = [
      { role: 'user', content: 'hello' },
      ...response,
    ];

    delivery.appendPendingSkills(messages);
    delivery.updateSkillsInContext();

    expect(delivery.appendPendingSkills(messages)).not.toBe(messages);
  });

  it('delivers no always-included skill body while it is unactivated', async () => {
    streamTextMock.mockImplementation(() => mockSuccessfulStream());
    const agent = createAgent();
    agent.loadSkill(
      makeSkill({ name: 'builtin', inclusion: SkillInclusion.ALWAYS })
    );

    await agent.submitMessage('first turn');

    expect(countUserTextsContaining(0, 'Content of builtin')).toBe(0);
  });

  it('re-records active skills after the context is cleared', async () => {
    streamTextMock.mockImplementation(() => mockSuccessfulStream());
    const agent = createAgent();
    agent.loadSkill(makeSkill({ name: 'tdd', inclusion: SkillInclusion.AUTO }));

    agent.activateSkill('tdd');
    await agent.submitMessage('first turn');
    agent.clear();
    await agent.submitMessage('second turn');

    expect(countUserTextsContaining(1, 'Content of tdd')).toBe(1);
  });

  it('re-delivers an activated always-included skill body after the context is cleared', async () => {
    streamTextMock.mockImplementation(() => mockSuccessfulStream());
    const agent = createAgent();
    const skill = makeSkill({
      name: 'builtin',
      inclusion: SkillInclusion.ALWAYS,
    });
    agent.loadSkill(skill);
    agent.loadSkill(
      makeSkill({ name: 'unused', inclusion: SkillInclusion.ALWAYS })
    );
    streamTextMock.mockImplementationOnce(() => {
      agent.activateSkill('builtin');
      return mockSuccessfulStream(makeSkillResponse(skill));
    });

    await agent.submitMessage('first turn');
    agent.clear();
    await agent.submitMessage('second turn');

    expect(countUserTextsContaining(1, 'Content of builtin')).toBe(1);
    expect(countUserTextsContaining(1, 'Content of unused')).toBe(0);
  });

  it('re-delivers the body when a delivered always-included skill is re-activated', async () => {
    streamTextMock.mockImplementation(() => mockSuccessfulStream());
    const agent = createAgent();
    const skill = makeSkill({
      name: 'builtin',
      inclusion: SkillInclusion.ALWAYS,
    });
    agent.loadSkill(skill);
    streamTextMock.mockImplementationOnce(() => {
      agent.activateSkill('builtin');
      return mockSuccessfulStream(makeSkillResponse(skill));
    });

    await agent.submitMessage('first turn');
    agent.deactivateSkill('builtin');
    await agent.submitMessage('second turn');
    agent.activateSkill('builtin');
    await agent.submitMessage('third turn');

    expect(countUserTextsContaining(2, '`builtin` has been deactivated')).toBe(
      1
    );
    expect(countUserTextsContaining(2, 'Content of builtin')).toBe(2);
  });
});

describe('AgentInstance.startLspServers', () => {
  type LspRegistryStub = { activateAll: ReturnType<typeof vi.fn> };

  function stubLspRegistry(
    instance: ReturnType<typeof mockAgentInstance>,
    activateAll: LspRegistryStub['activateAll']
  ): void {
    (instance as unknown as { lspRegistry: LspRegistryStub }).lspRegistry = {
      activateAll,
    };
  }

  it('activates every available server and reports the state change', async () => {
    const instance = mockAgentInstance(createAgent());
    const activateAll = vi.fn().mockResolvedValue(undefined);
    stubLspRegistry(instance, activateAll);
    const stateChanges = vi.fn();
    instance.on(AgentInstanceEvent.LSP_SERVER_STATE_CHANGE, stateChanges);

    await instance.startLspServers();

    expect(activateAll).toHaveBeenCalledOnce();
    expect(stateChanges).toHaveBeenCalledOnce();
  });

  it('reports the state change even when activation fails', async () => {
    const instance = mockAgentInstance(createAgent());
    const activateAll = vi.fn().mockRejectedValue(new Error('discovery broke'));
    stubLspRegistry(instance, activateAll);
    const stateChanges = vi.fn();
    instance.on(AgentInstanceEvent.LSP_SERVER_STATE_CHANGE, stateChanges);

    await expect(instance.startLspServers()).rejects.toThrow('discovery broke');

    expect(stateChanges).toHaveBeenCalledOnce();
  });
});

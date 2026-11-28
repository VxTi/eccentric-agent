import type { ModelMessage } from 'ai';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentEvents } from './agent-base';
import { SkillInclusion } from './skills/model';
import {
  mockSuccessfulStream,
  createAgent,
  makeSkill,
  useSkillResponse,
} from '@__testutils__/agent-fixtures';
import * as ai from 'ai';

const streamTextMock = vi.spyOn(ai, 'streamText');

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

export function countUserTextsContaining(
  callIndex: number,
  text: string
): number {
  return userTextsOfCall(callIndex).filter(content => content.includes(text))
    .length;
}

let promptCounter = 0;
vi.mock('./system-prompt', async importOriginal => ({
  ...(await importOriginal<typeof import('./system-prompt')>()),
  constructSystemPrompt: vi.fn(() =>
    Promise.resolve(`system prompt #${++promptCounter}`)
  ),
}));

afterEach(() => {
  streamTextMock.mockReset();
  promptCounter = 0;
});

describe('AgentBase.loadSkill', () => {
  it('seeds always-included skills as active and on-demand skills as inactive', () => {
    const agent = createAgent();
    agent.loadSkill(
      makeSkill({ name: 'builtin', inclusion: SkillInclusion.ALWAYS })
    );
    agent.loadSkill(
      makeSkill({ name: 'ondemand', inclusion: SkillInclusion.AUTO })
    );

    expect(agent.findSkill('builtin')?.active).toBe(true);
    expect(agent.findSkill('ondemand')?.active).toBe(false);
  });
});

describe('AgentBase.activateSkill', () => {
  it('marks the stored skill active and emits skill-activated', () => {
    const agent = createAgent();
    agent.loadSkill(makeSkill({ name: 'tdd', inclusion: SkillInclusion.AUTO }));
    const events: string[] = [];
    agent.on(AgentEvents.SKILL_ACTIVATED, skill => events.push(skill.name));

    agent.activateSkill('tdd');

    expect(agent.findSkill('tdd')?.active).toBe(true);
    expect(events).toEqual(['tdd']);
  });

  it('throws for a skill that was never loaded', () => {
    const agent = createAgent();

    expect(() => agent.activateSkill('missing')).toThrow('missing');
  });
});

describe('AgentBase.deactivateSkill', () => {
  it('marks the stored skill inactive and emits skill-deactivated', () => {
    const agent = createAgent();
    agent.loadSkill(makeSkill({ name: 'tdd', inclusion: SkillInclusion.AUTO }));
    agent.activateSkill('tdd');
    const events: string[] = [];
    agent.on(AgentEvents.SKILL_DEACTIVATED, skill => events.push(skill.name));

    agent.deactivateSkill('tdd');

    expect(agent.findSkill('tdd')?.active).toBe(false);
    expect(events).toEqual(['tdd']);
  });

  it('deactivates an always-included skill until it is reloaded', () => {
    const agent = createAgent();
    agent.loadSkill(
      makeSkill({ name: 'builtin', inclusion: SkillInclusion.ALWAYS })
    );

    agent.deactivateSkill('builtin');

    expect(agent.findSkill('builtin')?.active).toBe(false);
  });

  it('throws for a skill that was never loaded', () => {
    const agent = createAgent();

    expect(() => agent.deactivateSkill('missing')).toThrow('missing');
  });
});

describe('Agent system prompt invalidation', () => {
  it('rebuilds the system prompt when a skill is loaded after the first turn', async () => {
    streamTextMock.mockImplementation(() => mockSuccessfulStream());
    const agent = createAgent();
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
    const agent = createAgent();

    await agent.submitMessage('first turn');
    await agent.submitMessage('second turn');

    expect(systemPromptOfCall(0)).toBe('system prompt #1');
    expect(systemPromptOfCall(1)).toBe('system prompt #1');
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

  it('does not re-record a skill whose body a use_skill result delivered', async () => {
    const skill = makeSkill({ name: 'tdd', inclusion: SkillInclusion.AUTO });
    const agent = createAgent();
    agent.loadSkill(skill);
    streamTextMock.mockImplementationOnce(() => {
      agent.activateSkill('tdd');
      return mockSuccessfulStream(useSkillResponse(skill));
    });
    streamTextMock.mockImplementation(() => mockSuccessfulStream());

    await agent.submitMessage('first turn');
    await agent.submitMessage('second turn');

    expect(countUserTextsContaining(1, 'Content of tdd')).toBe(0);
  });

  it('records always-included skills nowhere but the system prompt', async () => {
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
});

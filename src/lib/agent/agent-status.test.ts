import { afterEach, describe, expect, it, vi } from 'vitest';
import { StatusFlag } from './agent-base';
import { createAgent } from '../../__testutils__/agent-fixtures';
import {
  fakeSuccessfulStream,
  streamTextMock,
} from '../../__testutils__/mock-ai';
import { discoverSkillFilesMock } from '../../__testutils__/mock-skill-discovery';

vi.mock('./skills/discovery', async () => {
  const { mockSkillDiscoveryModule } =
    await import('../../__testutils__/mock-skill-discovery');
  return mockSkillDiscoveryModule();
});

vi.mock('./system-prompt', () => ({
  constructSystemPrompt: vi.fn(() => Promise.resolve('test system prompt')),
  constructSkillStateReminder: vi.fn(() => null),
}));

afterEach(() => {
  streamTextMock.mockReset();
  discoverSkillFilesMock.mockReset();
});

describe('AgentBase.loadSkills', () => {
  it('sets the error flag without leaving the loading flag stuck', async () => {
    discoverSkillFilesMock.mockRejectedValue(
      new Error('skill discovery failed')
    );
    const agent = createAgent();

    const loaded = await agent.loadSkills();

    expect(loaded).toBe(false);
    expect(agent.status.has(StatusFlag.ERROR_LOADING_SKILLS)).toBe(true);
    expect(agent.status.has(StatusFlag.LOADING_SKILLS)).toBe(false);
  });
});

describe('Agent streaming status', () => {
  it('clears a previous streaming error when a new turn starts', async () => {
    streamTextMock.mockRejectedValueOnce(new Error('provider down'));
    streamTextMock.mockImplementationOnce(() => fakeSuccessfulStream());
    const agent = createAgent();

    await agent.submitMessage('first');
    expect(agent.status.has(StatusFlag.ERROR_STREAMING)).toBe(true);

    await agent.submitMessage('second');

    expect(agent.status.has(StatusFlag.ERROR_STREAMING)).toBe(false);
    expect(agent.status.has(StatusFlag.STREAMING)).toBe(false);
  });

  it('does not report an error when the turn is cancelled', async () => {
    streamTextMock.mockRejectedValueOnce(new Error('aborted'));
    const agent = createAgent();

    const turn = agent.submitMessage('hello');
    agent.cancel();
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
});

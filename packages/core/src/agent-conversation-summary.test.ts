import { afterEach, describe, expect, it, vi } from 'vitest';
import * as ai from 'ai';
import {
  createAgent,
  mockSuccessfulStream,
} from './__testutils__/agent-fixtures';
import { AgentEvents } from './agent-base';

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

afterEach(() => {
  streamTextMock.mockReset();
  generateTextMock.mockReset();
});

describe('Agent conversation summary', () => {
  it('emits CONVERSATION_SUMMARY with the generated title after the first successful turn', async () => {
    generateTextMock.mockResolvedValue({ title: 'Fix the flaky login test' });
    streamTextMock.mockImplementation(() => mockSuccessfulStream());
    const agent = createAgent();
    const titles: string[] = [];
    agent.on(AgentEvents.CONVERSATION_SUMMARY, title => titles.push(title));

    await agent.submitMessage('fix the flaky login test');

    await vi.waitFor(() =>
      expect(titles).toEqual(['Fix the flaky login test'])
    );
    expect(agent.conversationSummary).toBe('Fix the flaky login test');
  });

  it('generates the title only once — later turns do not regenerate it', async () => {
    generateTextMock.mockResolvedValue({ title: 'Refactor the parser' });
    streamTextMock.mockImplementation(() => mockSuccessfulStream());
    const agent = createAgent();

    await agent.submitMessage('first turn');
    await vi.waitFor(() =>
      expect(agent.conversationSummary).toBe('Refactor the parser')
    );

    await agent.submitMessage('second turn');
    await agent.submitMessage('third turn');

    expect(generateTextMock).toHaveBeenCalledTimes(1);
  });

  it('leaves the summary unset and emits nothing when generation fails', async () => {
    generateTextMock.mockRejectedValue(new Error('title model down'));
    streamTextMock.mockImplementation(() => mockSuccessfulStream());
    const agent = createAgent();
    const titles: string[] = [];
    agent.on(AgentEvents.CONVERSATION_SUMMARY, title => titles.push(title));

    await agent.submitMessage('hello');
    await vi.waitFor(() => expect(generateTextMock).toHaveBeenCalled());

    expect(agent.conversationSummary).toBeUndefined();
    expect(titles).toEqual([]);
  });

  it('generates a fresh title after clear()', async () => {
    generateTextMock.mockResolvedValue({ title: 'Initial title' });
    streamTextMock.mockImplementation(() => mockSuccessfulStream());
    const agent = createAgent();

    await agent.submitMessage('first turn');
    await vi.waitFor(() =>
      expect(agent.conversationSummary).toBe('Initial title')
    );

    agent.clear();

    generateTextMock.mockResolvedValue({ title: 'Fresh title' });
    await agent.submitMessage('second turn');
    await vi.waitFor(() =>
      expect(agent.conversationSummary).toBe('Fresh title')
    );

    expect(generateTextMock).toHaveBeenCalledTimes(2);
  });
});

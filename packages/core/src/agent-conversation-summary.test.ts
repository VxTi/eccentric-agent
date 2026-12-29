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

function createDeferredTitle(): {
  promise: Promise<{ title: string }>;
  resolve: (title: string) => void;
  reject: (error: Error) => void;
} {
  let resolveTitle!: (value: { title: string }) => void;
  let rejectTitle!: (error: Error) => void;
  const promise = new Promise<{ title: string }>((resolve, reject) => {
    resolveTitle = resolve;
    rejectTitle = reject;
  });
  return {
    promise,
    resolve: title => resolveTitle({ title }),
    reject: rejectTitle,
  };
}

describe('Agent conversation summary', () => {
  it('emits CONVERSATION_SUMMARY with the generated title after the first successful turn', async () => {
    generateTextMock.mockResolvedValue({ title: 'Fix the flaky login test' });
    streamTextMock.mockImplementation(() => mockSuccessfulStream());
    const agent = createAgent();
    const titles: string[] = [];
    agent.on(AgentEvents.CONVERSATION_SUMMARY, title => titles.push(title));

    await agent.submitMessage(
      'Please fix the flaky login test in the auth suite before the release'
    );

    await vi.waitFor(() =>
      expect(titles).toEqual(['Fix the flaky login test'])
    );
    expect.assert(agent.conversationSummary.hasValue());
    expect(agent.conversationSummary.value()).toBe('Fix the flaky login test');
  });

  it('generates the title only once — later turns do not regenerate it', async () => {
    generateTextMock.mockResolvedValue({ title: 'Refactor the parser' });
    streamTextMock.mockImplementation(() => mockSuccessfulStream());
    const agent = createAgent();

    await agent.submitMessage(
      'Please investigate the parser regression and document the fix in the changelog'
    );
    await vi.waitFor(() => {
      expect.assert(agent.conversationSummary.hasValue());
      expect(agent.conversationSummary.value()).toBe('Refactor the parser');
    });

    await agent.submitMessage(
      'Now continue cleaning up the remaining failing parser edge cases'
    );
    await agent.submitMessage(
      'Finally double check the changelog entry covers every fixed regression'
    );

    expect(generateTextMock).toHaveBeenCalledTimes(1);
  });

  it('falls back to the prompt as the title when generation fails', async () => {
    const prompt =
      'Explain how the retry backoff works in the networking layer please';
    generateTextMock.mockRejectedValue(new Error('title model down'));
    streamTextMock.mockImplementation(() => mockSuccessfulStream());
    const agent = createAgent();
    const titles: string[] = [];
    agent.on(AgentEvents.CONVERSATION_SUMMARY, title => titles.push(title));

    await agent.submitMessage(prompt);
    await vi.waitFor(() => expect(generateTextMock).toHaveBeenCalled());

    await vi.waitFor(() => {
      expect.assert(agent.conversationSummary.hasValue());
      expect(agent.conversationSummary.value()).toBe(prompt);
      expect(titles).toEqual([prompt]);
    });
  });

  it('generates a fresh title after clear()', async () => {
    generateTextMock.mockResolvedValue({ title: 'Initial title' });
    streamTextMock.mockImplementation(() => mockSuccessfulStream());
    const agent = createAgent();

    await agent.submitMessage(
      'Please help me review the pull request and summarize the changes today'
    );
    await vi.waitFor(() =>
      expect(agent.conversationSummary.value!()).toBe('Initial title')
    );

    agent.clear();

    generateTextMock.mockResolvedValue({ title: 'Fresh title' });
    await agent.submitMessage(
      'Now please take another careful look at the failing integration test suite'
    );
    await vi.waitFor(() => {
      expect.assert(agent.conversationSummary.hasValue());
      expect(agent.conversationSummary.value()).toBe('Fresh title');
    });

    expect(generateTextMock).toHaveBeenCalledTimes(2);
  });

  it('does not resurrect a cleared summary when in-flight generation settles', async () => {
    const title = createDeferredTitle();
    generateTextMock.mockReturnValue(title.promise);
    streamTextMock.mockImplementation(() => mockSuccessfulStream());
    const agent = createAgent();
    const titles: string[] = [];
    agent.on(AgentEvents.CONVERSATION_SUMMARY, summary => titles.push(summary));

    await agent.submitMessage(
      'Please investigate the parser regression and document the fix in the changelog'
    );
    await vi.waitFor(() => expect(generateTextMock).toHaveBeenCalled());

    agent.clear();
    title.resolve('Stale title');
    await new Promise(resolve => setTimeout(resolve, 0));

    expect.assert(!agent.conversationSummary.hasValue());
    expect(titles).toEqual([]);
  });

  it('does not fall back to the cleared prompt when in-flight generation fails after clear()', async () => {
    const title = createDeferredTitle();
    generateTextMock.mockReturnValue(title.promise);
    streamTextMock.mockImplementation(() => mockSuccessfulStream());
    const agent = createAgent();
    const titles: string[] = [];
    agent.on(AgentEvents.CONVERSATION_SUMMARY, summary => titles.push(summary));

    await agent.submitMessage(
      'Please investigate the parser regression and document the fix in the changelog'
    );
    await vi.waitFor(() => expect(generateTextMock).toHaveBeenCalled());

    agent.clear();
    title.reject(new Error('title model down'));
    await new Promise(resolve => setTimeout(resolve, 0));

    expect.assert(!agent.conversationSummary.hasValue());
    expect(titles).toEqual([]);
  });

  it.each`
    message                                                                       | title
    ${'hello'}                                                                    | ${'hello'}
    ${'  hello  '}                                                                | ${'hello'}
    ${'wonderfully extraordinary mesmerizing fantastical unbelievable adventure'} | ${'wonderfully extraordinary mesmerizing fantastical unbelievable adventure'}
    ${'fix the flaky login test'}                                                 | ${'fix the flaky login test'}
  `(
    'uses the short prompt "$title" as the title without a model call',
    async ({ message, title }) => {
      generateTextMock.mockResolvedValue({
        title: 'Should never be generated',
      });
      streamTextMock.mockImplementation(() => mockSuccessfulStream());
      const agent = createAgent();
      const titles: string[] = [];
      agent.on(AgentEvents.CONVERSATION_SUMMARY, t => titles.push(t));

      await agent.submitMessage(message);

      expect(titles).toEqual([title]);
      expect.assert(agent.conversationSummary.hasValue());
      expect(agent.conversationSummary.value()).toBe(title);
      expect(generateTextMock).not.toHaveBeenCalled();
    }
  );
});

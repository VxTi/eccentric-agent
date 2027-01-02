import { scheduler } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

beforeEach(() => {
  streamTextMock.mockImplementation(() => mockSuccessfulStream());
});
afterEach(() => {
  streamTextMock.mockReset();
  generateTextMock.mockReset();
});

describe('Agent conversation summary', () => {
  it('emits SESSION_TITLE_CHANGE with the generated title after the first successful turn', async () => {
    generateTextMock.mockResolvedValue({ title: 'Fix the flaky login test' });
    const agent = createAgent();
    const titles: string[] = [];
    agent.on(AgentEvents.SESSION_TITLE_CHANGE, title => titles.push(title));

    await agent.submitMessage(
      'Please fix the flaky login test in the auth suite before the release'
    );

    await vi.waitFor(() => {
      expect(titles).toEqual(['Fix the flaky login test']);
      expect.assert(agent.conversationSummary.hasValue());
      expect(agent.conversationSummary.value()).toBe(
        'Fix the flaky login test'
      );
    });
  });

  it('generates the title only once — later turns do not regenerate it', async () => {
    generateTextMock.mockResolvedValue({ title: 'Refactor the parser' });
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
    const agent = createAgent();
    const sessionTitles: string[] = [];
    agent.on(AgentEvents.SESSION_TITLE_CHANGE, title =>
      sessionTitles.push(title)
    );

    await agent.submitMessage(prompt);
    await vi.waitFor(() => expect(generateTextMock).toHaveBeenCalled());

    expect.assert(agent.conversationSummary.hasValue());
    expect(agent.conversationSummary.value()).toBe(prompt);
    expect(sessionTitles).toEqual([prompt]);
  });

  it('generates a fresh title after clear()', async () => {
    generateTextMock.mockResolvedValue({ title: 'Initial title' });
    const agent = createAgent();

    await agent.submitMessage(
      'Please help me review the pull request and summarize the changes today'
    );

    await vi.waitFor(() => {
      expect.assert(
        agent.conversationSummary.hasValue(),
        'Expecting conversation summary to be present after first successful turn'
      );
      expect(agent.conversationSummary.value()).toBe('Initial title');
    });
    agent.clear();

    generateTextMock.mockResolvedValue({ title: 'Fresh title' });
    await agent.submitMessage(
      'Now please take another careful look at the failing integration test suite'
    );
    await vi.waitFor(() => {
      expect.assert(
        agent.conversationSummary.hasValue(),
        'Expecting conversation summary to be present after second successful turn'
      );
      expect(agent.conversationSummary.value()).toBe('Fresh title');
    });

    expect(generateTextMock).toHaveBeenCalledTimes(2);
  });

  it('does not resurrect a cleared summary when in-flight generation settles', async () => {
    const title = Promise.withResolvers<string>();
    generateTextMock.mockReturnValue(title.promise);
    const agent = createAgent();
    const titles: string[] = [];
    agent.on(AgentEvents.SESSION_TITLE_CHANGE, title => titles.push(title));

    await agent.submitMessage(
      'Please investigate the parser regression and document the fix in the changelog'
    );
    await vi.waitFor(() => expect(generateTextMock).toHaveBeenCalled());

    agent.clear();
    title.resolve('Stale title');
    await scheduler.yield();

    expect.assert(
      !agent.conversationSummary.hasValue(),
      'Expected conversation summary not to have a value'
    );
    expect(titles).toEqual([]);
  });

  it('does not fall back to the cleared prompt when in-flight generation fails after clear()', async () => {
    const title = Promise.withResolvers<string>();
    generateTextMock.mockReturnValue(title.promise);
    const agent = createAgent();
    const titles: string[] = [];
    agent.on(AgentEvents.SESSION_TITLE_CHANGE, summary => titles.push(summary));

    await agent.submitMessage(
      'Please investigate the parser regression and document the fix in the changelog'
    );
    await vi.waitFor(() => expect(generateTextMock).toHaveBeenCalled());

    agent.clear();
    title.reject(new Error('title model down'));
    await scheduler.yield();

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
      const agent = createAgent();
      const sessionTitles: string[] = [];
      agent.on(AgentEvents.SESSION_TITLE_CHANGE, t => sessionTitles.push(t));

      await agent.submitMessage(message);

      expect(sessionTitles).toEqual([title]);
      expect.assert(agent.conversationSummary.hasValue());
      expect(agent.conversationSummary.value()).toBe(title);
      expect(generateTextMock).not.toHaveBeenCalled();
    }
  );
});

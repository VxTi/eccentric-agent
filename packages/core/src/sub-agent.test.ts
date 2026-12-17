import type { AgentBase } from './agent-base';
import type { NotifierChannel } from './events/notifier';
import type { ToolChannelParams } from './tools/tool-definition';
import { createAgent, makeSkill } from './__testutils__/agent-fixtures';
import { type Result } from '@eccentric-agent/utils';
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
    streamTextMock.mockImplementation(
      ({ abortSignal }: { abortSignal: AbortSignal }) => ({
        consumeStream: () =>
          new Promise<void>(resolve => {
            if (abortSignal.aborted) resolve();
            else
              abortSignal.addEventListener('abort', () => resolve(), {
                once: true,
              });
          }),
      })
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

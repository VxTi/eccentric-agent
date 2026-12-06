import type { AgentBase } from './agent-base';
import type { NotifierChannel } from '../events/notifier';
import type { ToolChannelParams } from './tools/tool-definition';
import { createAgent, makeSkill } from '@__testutils__/agent-fixtures';
import { describe, expect, it } from 'vitest';
import { SkillInclusion } from './skills/model';
import { SubAgent } from './sub-agent';

const channel = {
  notify: () => {},
  addInterceptor: () => {},
  channelId: 'test-channel',
} as unknown as NotifierChannel<ToolChannelParams>;

function buildSubAgent(primary: AgentBase, skills?: string[]): SubAgent {
  return new SubAgent({
    goal: 'do the thing',
    callback: () => {},
    signal: new AbortController().signal,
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

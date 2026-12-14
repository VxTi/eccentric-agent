import { describe, expect, it } from 'vitest';
import { makeSkill, testAgent } from '../../__testutils__/agent-fixtures';
import type { AgentBase } from '../../agent-base';
import type { NotifierChannel } from '../../events/notifier';
import type { ToolChannelParams } from '../tool-definition';
import { useSkill } from './skill';

function runTool(agent: AgentBase, input: { skill: string }) {
  const channel = {
    notify: () => {},
  } as unknown as NotifierChannel<ToolChannelParams>;
  return useSkill.handle({
    input,
    channel,
    signal: new AbortController().signal,
    agent,
  }) as {
    ok: boolean;
    data?: { data?: Record<string, unknown> };
    error?: string;
  };
}

describe('use_skill', () => {
  it('activates the skill and acknowledges without returning the body', () => {
    const agent = testAgent();
    agent.loadSkill(makeSkill({ name: 'caveman' }));

    const result = runTool(agent, { skill: 'caveman' });

    expect(result).toMatchObject({
      ok: true,
      data: { data: { skill: 'caveman' } },
    });
    expect(Object.keys(result.data?.data ?? {})).toEqual(['skill']);
    expect(agent.getSkillByName('caveman')?.active).toBe(true);
  });

  it('fails for a skill that was never loaded', () => {
    const agent = testAgent();

    const result = runTool(agent, { skill: 'ghost' });

    expect(result).toMatchObject({
      ok: false,
      error: 'Skill `ghost` not found',
    });
  });
});

import { describe, expect, it } from 'vitest';
import { makeSkill, testAgent } from '../../__testutils__/agent-fixtures';
import { mockToolContext } from '../../__testutils__/tool-fixtures';
import type { IAgent } from '../../agent-base';
import { useSkill } from './skill';

function runTool(agent: IAgent, input: { skill: string }) {
  return useSkill.handle({
    input,
    toolContext: mockToolContext({ agent }),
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
    const skill = agent.getSkillByName('caveman');
    if (!skill.hasValue()) throw new Error('expected the skill to be loaded');
    expect(skill.value().active).toBe(true);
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

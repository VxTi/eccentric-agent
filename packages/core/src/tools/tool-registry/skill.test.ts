import { describe, expect, it } from 'vitest';
import { makeSkill, mockAgent } from '../../__testutils__/agent-fixtures';
import { mockToolContext } from '../../__testutils__/tool-fixtures';
import type { IAgent } from '../../agent-base';
import { useSkill } from './skill';

async function runTool(agent: IAgent, input: { skill: string }) {
  return Promise.resolve(
    useSkill.handle({
      input,
      toolContext: mockToolContext({ agent }),
    })
  );
}

describe('use_skill', () => {
  it('activates the skill and acknowledges without returning the body', async () => {
    const agent = mockAgent();
    agent.loadSkill(makeSkill({ name: 'caveman' }));

    const result = await runTool(agent, { skill: 'caveman' });

    expect(result).toMatchObject({
      ok: true,
      data: { data: { skill: 'caveman' } },
    });
    expect(Object.keys(result.data?.data ?? {})).toEqual(['skill']);
    const skill = agent.getSkillByName('caveman');
    expect.assert(skill.hasValue(), 'expected the skill to be loaded');
    expect(skill.value().active).toBe(true);
  });

  it('fails for a skill that was never loaded', async () => {
    const agent = mockAgent();

    const result = await runTool(agent, { skill: 'ghost' });

    expect(result).toMatchObject({
      ok: false,
      error: 'Skill `ghost` not found',
    });
  });
});

import { describe, expect, it } from 'vitest';
import { createAgent, makeSkill } from './__testutils__/agent-fixtures';
import { AGENT_COMMANDS, getAgentCommands } from './commands';
import { SkillInclusion } from './skills/model';

describe('AGENT_COMMANDS', () => {
  it('defines the agent-level built-in commands', () => {
    expect(AGENT_COMMANDS).toEqual([
      { name: 'clear', description: 'Clears the context window' },
      {
        name: 'compact',
        description: 'Summarizes the conversation to free context window space',
      },
      { name: 'effort', description: 'Cycles the reasoning effort level' },
      { name: 'model', description: 'Selects the model used for inference' },
    ]);
  });
});

describe('getAgentCommands', () => {
  it('offers the built-in commands and every toggleable skill', () => {
    const agent = createAgent();
    agent.loadSkill(makeSkill({ name: 'tdd' }));
    agent.loadSkill(makeSkill({ name: 'debug' }));

    const commands = getAgentCommands(agent);

    expect(commands).toEqual([
      ...AGENT_COMMANDS,
      { name: 'tdd', description: 'Description of tdd' },
      { name: 'debug', description: 'Description of debug' },
    ]);
  });

  it('keeps an active skill in the list while it is active', () => {
    const agent = createAgent();
    agent.loadSkill(makeSkill({ name: 'tdd' }));
    agent.activateSkill('tdd');

    expect(getAgentCommands(agent).some(c => c.name === 'tdd')).toBe(true);
  });

  it('excludes always-included skills, which cannot be toggled', () => {
    const agent = createAgent();
    agent.loadSkill(
      makeSkill({ name: 'always-on', inclusion: SkillInclusion.ALWAYS })
    );

    expect(getAgentCommands(agent).some(c => c.name === 'always-on')).toBe(
      false
    );
  });
});

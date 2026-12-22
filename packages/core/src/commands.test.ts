import { describe, expect, it } from 'vitest';
import { createAgent, makeSkill } from './__testutils__/agent-fixtures';
import {
  AGENT_COMMANDS,
  CommandAvailability,
  getAgentCommands,
} from './commands';
import { SkillInclusion } from './skills/model';

describe('AGENT_COMMANDS', () => {
  it('defines the agent-level built-in commands', () => {
    expect(AGENT_COMMANDS).toEqual([
      {
        type: 'command',
        name: 'clear',
        description: 'Clears the context window',
        availability: CommandAvailability.ALL,
      },
      {
        type: 'command',
        name: 'compact',
        description: 'Summarizes the conversation to free context window space',
        availability: CommandAvailability.ALL,
      },
      {
        type: 'command',
        name: 'effort',
        description: 'Cycles the reasoning effort level',
        availability: CommandAvailability.ALL,
      },
      {
        type: 'command',
        name: 'model',
        description: 'Selects the model used for inference',
        availability: CommandAvailability.ALL,
      },
      {
        type: 'command',
        name: 'diff',
        description: 'Shows a rich diff of the files changed this session',
        availability: CommandAvailability.TUI,
      },
      {
        type: 'command',
        name: 'quit',
        description: 'Exits the agent',
        availability: CommandAvailability.TUI,
      },
      {
        type: 'command',
        name: 'mcp',
        description: 'Shows loaded MCP servers and their tools',
        availability: CommandAvailability.TUI,
      },
      {
        type: 'command',
        name: 'lsp',
        description: 'Shows active and available language servers',
        availability: CommandAvailability.TUI,
      },
      {
        type: 'command',
        name: 'system-prompt',
        description: 'Prints the current system prompt',
        availability: CommandAvailability.TUI,
      },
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
      { type: 'skill', name: 'tdd', description: 'Description of tdd' },
      { type: 'skill', name: 'debug', description: 'Description of debug' },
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

  it('offers all nine built-in commands plus skills to the TUI', () => {
    const agent = createAgent();
    agent.loadSkill(makeSkill({ name: 'tdd' }));

    const commands = getAgentCommands(agent, CommandAvailability.TUI);

    expect(commands.map(c => c.name)).toEqual([
      'clear',
      'compact',
      'effort',
      'model',
      'diff',
      'quit',
      'mcp',
      'lsp',
      'system-prompt',
      'tdd',
    ]);
  });

  it('excludes TUI-only commands but keeps shared commands and skills for ACP', () => {
    const agent = createAgent();
    agent.loadSkill(makeSkill({ name: 'tdd' }));

    const commands = getAgentCommands(agent, CommandAvailability.ACP);

    expect(commands.map(c => c.name)).toEqual([
      'clear',
      'compact',
      'effort',
      'model',
      'tdd',
    ]);
  });
});

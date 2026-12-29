import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createAgent,
  makeSkill,
  mockAgentInstance,
} from '@eccentric-agent/core/__testutils__/agent-fixtures';
import type { Agent } from '@eccentric-agent/core';
import { getCommandSuggestions, processCommand } from './commands';

const discoverSkillFilesMock = vi.hoisted(() => vi.fn());

vi.mock('../../../../core/src/skills/discovery', () => ({
  discoverSkillFiles: discoverSkillFilesMock,
}));

vi.mock('../../../../core/src/system-prompt', () => ({
  constructSystemPrompt: vi.fn(() => Promise.resolve('test system prompt')),
  constructSkillStateReminder: vi.fn(() => null),
}));

afterEach(() => {
  discoverSkillFilesMock.mockReset();
});

describe('command suggestions', () => {
  it('offers the compact command', () => {
    const agent = createAgent();

    expect(getCommandSuggestions(agent).some(c => c.value === 'compact')).toBe(
      true
    );
  });

  it('offers the TUI-only diff command defined in core', () => {
    const agent = createAgent();

    expect(getCommandSuggestions(agent).some(c => c.value === 'diff')).toBe(
      true
    );
  });

  it('marks active skills with a checkmark before their description', async () => {
    discoverSkillFilesMock.mockResolvedValue([
      makeSkill({ name: 'caveman' }),
      makeSkill({ name: 'sleepy' }),
    ]);
    const agent: Agent = createAgent();
    await agent.loadSkills();
    agent.activateSkill('sleepy');

    const suggestions = getCommandSuggestions(agent);

    expect(suggestions.find(s => s.value === 'caveman')?.description).toBe(
      'Description of caveman'
    );
    expect(suggestions.find(s => s.value === 'sleepy')?.description).toBe(
      '✓ Description of sleepy'
    );
  });
});

describe('processCommand', () => {
  it('compacts the agent context on `compact`', async () => {
    const agent: Agent = createAgent();
    const compact = vi.spyOn(agent, 'compact').mockResolvedValue(undefined);

    await processCommand('compact', mockAgentInstance(agent));

    expect(compact).toHaveBeenCalledOnce();
  });

  it('ignores unknown commands', async () => {
    const agent: Agent = createAgent();
    const compact = vi.spyOn(agent, 'compact');

    await processCommand('nonsense-command', mockAgentInstance(agent));

    expect(compact).not.toHaveBeenCalled();
  });
});

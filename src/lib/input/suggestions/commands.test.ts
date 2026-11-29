import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAgent } from '@__testutils__/agent-fixtures';
import type { Agent } from '../../agent/agent';
import { getCommandSuggestions, processCommand } from './commands';

const discoverSkillFilesMock = vi.hoisted(() => vi.fn());

vi.mock('../../agent/skills/discovery', () => ({
  discoverSkillFiles: discoverSkillFilesMock,
}));

vi.mock('../../agent/system-prompt', () => ({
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
});

describe('processCommand', () => {
  it('compacts the agent context on `compact`', async () => {
    const agent: Agent = createAgent();
    const compact = vi.spyOn(agent, 'compact').mockResolvedValue(undefined);

    await processCommand('compact', agent);

    expect(compact).toHaveBeenCalledOnce();
  });

  it('ignores unknown commands', async () => {
    const agent: Agent = createAgent();
    const compact = vi.spyOn(agent, 'compact');

    await processCommand('nonsense-command', agent);

    expect(compact).not.toHaveBeenCalled();
  });
});

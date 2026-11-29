import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeSkill } from '@__testutils__/agent-fixtures';
import { SkillInclusion } from './skills/model';
import {
  constructSkillStateReminder,
  constructSystemPrompt,
} from './system-prompt';

const fsMock = vi.hoisted(() => ({
  glob: vi.fn<() => Iterable<string>>(),
  readFileSync: vi.fn(),
}));

vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    default: {
      ...actual,
      promises: { ...actual.promises, glob: fsMock.glob },
      readFileSync: fsMock.readFileSync,
    },
  };
});

const alwaysSkill = makeSkill({
  name: 'always-skill',
  inclusion: SkillInclusion.ALWAYS,
});
const autoSkill = makeSkill({
  name: 'auto-skill',
  inclusion: SkillInclusion.AUTO,
});

const fakeCwd = '/nonexistent/eccentric-system-prompt-test';

beforeEach(() => {
  fsMock.glob.mockReset();
  fsMock.readFileSync.mockReset();
  fsMock.glob.mockReturnValue([]);
});

describe('constructSystemPrompt', () => {
  it('embeds the full content of always-included skills', async () => {
    const prompt = await constructSystemPrompt({
      mcpServers: [],
      cwd: fakeCwd,
      gitIgnore: new Set(),
      skills: [alwaysSkill, autoSkill],
    });

    expect(prompt).toContain('Content of always-skill');
  });

  it('lists on-demand skills by name and description without their content', async () => {
    const prompt = await constructSystemPrompt({
      mcpServers: [],
      cwd: fakeCwd,
      gitIgnore: new Set(),
      skills: [alwaysSkill, autoSkill],
    });

    expect(prompt).toContain('auto-skill');
    expect(prompt).toContain('Description of auto-skill');
    expect(prompt).not.toContain('Content of auto-skill');
  });

  it('embeds the content of a discovered agent file', async () => {
    fsMock.glob.mockReturnValue(['AGENTS.md']);
    fsMock.readFileSync.mockReturnValue('# Project instructions');

    const prompt = await constructSystemPrompt({
      mcpServers: [],
      cwd: fakeCwd,
      gitIgnore: new Set(),
      skills: [],
    });

    expect(fsMock.glob).toHaveBeenCalledWith(
      expect.stringContaining('AGENTS'),
      expect.objectContaining({ cwd: fakeCwd })
    );
    expect(prompt).toContain('# Project instructions');
  });
});

describe('constructSystemPrompt memories fragment', () => {
  it('includes the title and summary of a saved memory', async () => {
    const prompt = await constructSystemPrompt({
      mcpServers: [],
      cwd: fakeCwd,
      gitIgnore: new Set(),
      skills: [],
      memories: [
        {
          title: 'User prefers pnpm',
          summary: 'Package manager is pnpm, never npm.',
        },
      ],
    });

    expect(prompt).toContain('User prefers pnpm');
    expect(prompt).toContain('Package manager is pnpm, never npm.');
  });

  it('omits the memories fragment when there are no memories', async () => {
    const prompt = await constructSystemPrompt({
      mcpServers: [],
      cwd: fakeCwd,
      gitIgnore: new Set(),
      skills: [],
      memories: [],
    });

    expect(prompt).not.toContain('The following memories');
  });

  it('renders multiple memories as a list', async () => {
    const prompt = await constructSystemPrompt({
      mcpServers: [],
      cwd: fakeCwd,
      gitIgnore: new Set(),
      skills: [],
      memories: [
        {
          title: 'User prefers pnpm',
          summary: 'Package manager is pnpm, never npm.',
        },
        {
          title: 'Vitest over jest',
          summary: 'All tests run through vitest.',
        },
      ],
    });

    expect(prompt).toContain(
      '- User prefers pnpm: Package manager is pnpm, never npm.'
    );
    expect(prompt).toContain(
      '- Vitest over jest: All tests run through vitest.'
    );
  });
});

describe('constructSkillStateReminder', () => {
  it('includes the name and content of an activated skill', () => {
    const reminder = constructSkillStateReminder({
      activated: [{ ...autoSkill, active: true }],
      deactivated: [],
    });

    expect(reminder).toContain('auto-skill');
    expect(reminder).toContain('Content of auto-skill');
  });

  it('names a deactivated skill without its content', () => {
    const reminder = constructSkillStateReminder({
      activated: [],
      deactivated: ['auto-skill'],
    });

    expect(reminder).toContain('`auto-skill` has been deactivated');
    expect(reminder).not.toContain('Content of auto-skill');
  });

  it('returns null when nothing changed', () => {
    expect(
      constructSkillStateReminder({ activated: [], deactivated: [] })
    ).toBeNull();
  });
});

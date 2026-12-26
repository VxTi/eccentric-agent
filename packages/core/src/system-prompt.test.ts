import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolve } from 'node:path';
import { makeSkill } from './__testutils__/agent-fixtures';
import { SkillInclusion } from './skills/model';
import type { MCP } from './mcp/mcp';
import {
  constructSkillActivationMessage,
  constructSkillStateReminder,
  constructSystemPrompt,
} from './system-prompt';

const fsMock = vi.hoisted(() => ({
  readdir: vi.fn<() => Promise<string[]>>(),
  readFileSync: vi.fn(),
}));

vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    default: {
      ...actual,
      promises: { ...actual.promises, readdir: fsMock.readdir },
      readFileSync: fsMock.readFileSync,
    },
  };
});

const lspMock = vi.hoisted(() => ({
  discoverLspServers: vi.fn(),
  isServerAvailable: vi.fn<() => boolean>(),
}));

vi.mock('./lsp', () => ({
  discoverLspServers: lspMock.discoverLspServers,
  isServerAvailable: lspMock.isServerAvailable,
}));

const configuredLspServer = {
  name: 'gopls',
  definition: {
    name: 'gopls',
    command: 'gopls',
    args: [],
    sourcePath: 'builtin',
  },
  sourcePath: 'builtin',
};

const alwaysSkill = makeSkill({
  name: 'always-skill',
  inclusion: SkillInclusion.ALWAYS,
});
const autoSkill = makeSkill({
  name: 'auto-skill',
  inclusion: SkillInclusion.AUTO,
});

const mockCwd = '/nonexistent/eccentric-system-prompt-test';

beforeEach(() => {
  fsMock.readdir.mockReset();
  fsMock.readFileSync.mockReset();
  fsMock.readdir.mockResolvedValue([]);
  lspMock.discoverLspServers.mockReset();
  lspMock.isServerAvailable.mockReset();
  lspMock.discoverLspServers.mockResolvedValue({
    servers: [],
    failures: [],
    disabled: [],
  });
  lspMock.isServerAvailable.mockReturnValue(false);
});

describe('constructSystemPrompt', () => {
  it('lists always-included skills by name and description with a proactive-use nudge', async () => {
    const prompt = await constructSystemPrompt({
      mcpServers: [],
      cwd: mockCwd,
      gitIgnore: new Set(),
      skills: [alwaysSkill, autoSkill],
    });

    expect(prompt).toContain('apply whenever the current work matches');
    expect(prompt).toContain('always-skill');
    expect(prompt).toContain('Description of always-skill');
    expect(prompt).not.toContain('Content of always-skill');
  });

  it('lists on-demand skills by name and description without their content', async () => {
    const prompt = await constructSystemPrompt({
      mcpServers: [],
      cwd: mockCwd,
      gitIgnore: new Set(),
      skills: [alwaysSkill, autoSkill],
    });

    expect(prompt).toContain('auto-skill');
    expect(prompt).toContain('Description of auto-skill');
    expect(prompt).not.toContain('Content of auto-skill');
  });

  it('embeds the content of a discovered agent file', async () => {
    fsMock.readdir.mockResolvedValue(['AGENTS.md']);
    fsMock.readFileSync.mockReturnValue('# Project instructions');

    const prompt = await constructSystemPrompt({
      mcpServers: [],
      cwd: mockCwd,
      gitIgnore: new Set(),
      skills: [],
    });

    expect(fsMock.readdir).toHaveBeenCalledWith(mockCwd, {
      recursive: true,
    });
    expect(prompt).toContain('# Project instructions');
  });

  it('reads the discovered agent file relative to the agent cwd, not the process cwd', async () => {
    fsMock.readdir.mockResolvedValue(['AGENTS.md']);
    fsMock.readFileSync.mockReturnValue('# Project instructions');

    await constructSystemPrompt({
      mcpServers: [],
      cwd: mockCwd,
      gitIgnore: new Set(),
      skills: [],
    });

    expect(fsMock.readFileSync).toHaveBeenCalledWith(
      resolve(mockCwd, 'AGENTS.md'),
      'utf-8'
    );
  });
});

describe('constructSystemPrompt memories fragment', () => {
  it('includes the title and summary of a saved memory', async () => {
    const prompt = await constructSystemPrompt({
      mcpServers: [],
      cwd: mockCwd,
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
      cwd: mockCwd,
      gitIgnore: new Set(),
      skills: [],
      memories: [],
    });

    expect(prompt).not.toContain('The following memories');
  });

  it('renders multiple memories as a list', async () => {
    const prompt = await constructSystemPrompt({
      mcpServers: [],
      cwd: mockCwd,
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

describe('constructSystemPrompt tool preference', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  function mockMcpServer(updates: Partial<{ name: string }> = {}): MCP {
    const { name = 'mock-mcp-server' } = updates;
    return {
      params: {
        name,
        client: { listTools: () => Promise.resolve({ tools: [] }) },
      },
      withAuth: <T>(operation: () => Promise<T>) => operation(),
    } as unknown as MCP;
  }

  const jetbrainsMcp = mockMcpServer({ name: 'jetbrains' });
  const promptProps = {
    cwd: mockCwd,
    gitIgnore: new Set<string>(),
    skills: [],
  };

  function stubNonJetbrainsTerminal(): void {
    for (const key of [
      'CURSOR_CLI',
      'TERM_PROGRAM',
      '__CFBundleIdentifier',
      'INTELLIJ',
      'TERMINAL_EMULATOR',
    ]) {
      vi.stubEnv(key, '');
    }
  }

  it.each`
    envVar                    | value
    ${'TERMINAL_EMULATOR'}    | ${'JetBrains-JediTerm'}
    ${'INTELLIJ'}             | ${'1'}
    ${'__CFBundleIdentifier'} | ${'com.jetbrains.webstorm'}
  `(
    'prefers JetBrains tools when $envVar is detected',
    async ({ envVar, value }) => {
      vi.stubEnv(envVar, value);

      const prompt = await constructSystemPrompt({
        ...promptProps,
        mcpServers: [jetbrainsMcp],
      });
      expect(prompt).toContain('prefer the JetBrains MCP tools');
      expect(prompt).not.toContain('prefer the regular tools');
    }
  );

  it('falls back to regular tools when the jetbrains MCP server is not connected', async () => {
    vi.stubEnv('INTELLIJ', '1');

    const prompt = await constructSystemPrompt({
      ...promptProps,
      mcpServers: [],
    });

    expect(prompt).toContain('prefer the regular tools');
    expect(prompt).not.toContain('prefer the JetBrains MCP tools');
  });

  it('falls back to regular tools outside JetBrains IDEs even when the jetbrains MCP is connected', async () => {
    stubNonJetbrainsTerminal();

    const prompt = await constructSystemPrompt({
      ...promptProps,
      mcpServers: [jetbrainsMcp],
    });

    expect(prompt).toContain('prefer the regular tools');
    expect(prompt).not.toContain('prefer the JetBrains MCP tools');
  });
});

describe('constructSystemPrompt LSP steer', () => {
  const promptProps = {
    cwd: mockCwd,
    gitIgnore: new Set<string>(),
    skills: [],
  };

  it('steers symbol lookup toward the lsp tool when a language server is available', async () => {
    lspMock.discoverLspServers.mockResolvedValue({
      servers: [configuredLspServer],
      failures: [],
      disabled: [],
    });
    lspMock.isServerAvailable.mockReturnValue(true);

    const prompt = await constructSystemPrompt({
      ...promptProps,
      mcpServers: [],
    });

    expect(prompt).toContain('prefer the `lsp` tool');
    expect(prompt).toContain('over\n  text search and whole-file reads');
  });

  it('keeps tool-agnostic guidance when no language server is discovered', async () => {
    const prompt = await constructSystemPrompt({
      ...promptProps,
      mcpServers: [],
    });

    expect(prompt).not.toContain('prefer the `lsp` tool');
    expect(prompt).toContain('Pick the narrowest tool for the job');
  });

  it('keeps tool-agnostic guidance when the language server command is missing', async () => {
    lspMock.discoverLspServers.mockResolvedValue({
      servers: [configuredLspServer],
      failures: [],
      disabled: [],
    });
    lspMock.isServerAvailable.mockReturnValue(false);

    const prompt = await constructSystemPrompt({
      ...promptProps,
      mcpServers: [],
    });

    expect(prompt).not.toContain('prefer the `lsp` tool');
    expect(prompt).toContain('Pick the narrowest tool for the job');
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

describe('constructSkillActivationMessage', () => {
  it('delivers the skill body as a hidden reminder with activation instructions', () => {
    const message = constructSkillActivationMessage(
      makeSkill({ name: 'caveman', content: 'Terse caveman voice.' })
    );

    expect(message).toContain('<system-reminder>');
    expect(message).toContain('`caveman`');
    expect(message).toContain('Terse caveman voice.');
    expect(message).toContain('</system-reminder>');
  });
});

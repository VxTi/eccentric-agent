import { ConfigScope } from '../../config/types';
import type { IAgent } from '../../agent-base';
import { createAgentInstance } from '../../agent-instance';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgent } from '../../__testutils__';
import { mockToolContext } from '../../__testutils__/tool-fixtures';
import {
  mockFs,
  resetMockFs,
} from '@eccentric-agent/utils/__testutils__/mock-fs';
import { saveMemory } from './memory';

const configDiscovery = vi.hoisted(() => ({
  baseDir: undefined as string | undefined,
  userDir: undefined as string | undefined,
}));

vi.mock('../../config/discovery', async importOriginal => {
  const actual =
    await importOriginal<typeof import('../../config/discovery')>();
  const { existsSync } = await import('node:fs');
  const memoryPathIn = (dir: string | undefined) => {
    if (dir === undefined) return undefined;
    const filePath = `${dir}/MEMORY.md`;
    return existsSync(filePath) ? filePath : undefined;
  };
  return {
    ...actual,
    getMemoryFilePaths: (cwd: string) =>
      cwd === configDiscovery.baseDir
        ? {
            user: memoryPathIn(configDiscovery.userDir),
            project: memoryPathIn(configDiscovery.baseDir),
          }
        : {},
    getMemorySaveFilePath: (cwd: string, scope?: string) =>
      scope === 'user'
        ? `${configDiscovery.userDir ?? '/user-home/.agents'}/MEMORY.md`
        : cwd === configDiscovery.baseDir
          ? `${configDiscovery.baseDir}/MEMORY.md`
          : `${cwd}/.agents/MEMORY.md`,
  };
});

type HandleResult = Awaited<ReturnType<typeof saveMemory.handle>>;

const mockCwd = '/memory-tool-test';

function run(
  agent: IAgent,
  input: { title: string; summary: string; scope?: ConfigScope }
): Promise<HandleResult> {
  return Promise.resolve(
    saveMemory.handle({
      input,
      toolContext: mockToolContext({ agent }),
    })
  );
}

beforeEach(() => {
  resetMockFs();
  configDiscovery.baseDir = mockCwd;
});

describe('save_memory', () => {
  it('stores the memory on the agent and returns it', async () => {
    const agent = createAgent(mockCwd);
    const result = await run(agent, { title: 'X', summary: 'Y' });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.data).toEqual({ title: 'X', summary: 'Y' });
    expect(agent.memory.memories).toContainEqual({ title: 'X', summary: 'Y' });
  });

  it('accumulates sequential saves in order', async () => {
    const agent = createAgent(mockCwd);
    await run(agent, { title: 'first', summary: 'one' });
    await run(agent, { title: 'second', summary: 'two' });

    expect(agent.memory.memories.map(m => m.title)).toEqual([
      'first',
      'second',
    ]);
  });

  it('mentions the title in its output string', async () => {
    const agent = createAgent(mockCwd);
    const toolContext = mockToolContext({ agent });
    const result = await run(agent, { title: 'alpha', summary: 'sum' });

    if (!result.ok) throw new Error('expected a successful handle result');
    expect(
      saveMemory.outputToString({
        output: result.data.data,
        context: {},
        toolContext,
      })
    ).toContain('alpha');
  });

  it('does not invalidate the cached system prompt', async () => {
    const promptAgent = createAgent(mockCwd);
    const before = await promptAgent.getSystemPrompt();

    await promptAgent.memory.save({ title: 'T', summary: 'S' });
    const after = await promptAgent.getSystemPrompt();

    expect(after).toBe(before);
  });
});

describe('save_memory across sessions', () => {
  it('persists the memory to MEMORY.md on disk', async () => {
    const agent = createAgent(mockCwd);

    await run(agent, {
      title: 'Prefers pnpm',
      summary: 'Uses pnpm, never npm.',
    });

    const content = mockFs.files.get(`${mockCwd}/MEMORY.md`);
    expect(content).toContain('Prefers pnpm');
    expect(content).toContain('Uses pnpm, never npm.');
  });

  it('a new agent on the same config dir loads the memory and renders it in the system prompt', async () => {
    const agent = createAgent(mockCwd);
    await run(agent, {
      title: 'Prefers pnpm',
      summary: 'Uses pnpm, never npm.',
    });

    // The system prompt hook is registered by the instance factory, not by a
    // bare Agent.
    const agent2 = createAgentInstance({
      cwd: mockCwd,
      lifetimeController: new AbortController(),
    }).agent;
    await agent2.loadMemories();
    expect(agent2.memory.memories).toContainEqual({
      title: 'Prefers pnpm',
      summary: 'Uses pnpm, never npm.',
    });

    const prompt = await agent2.getSystemPrompt();
    expect(prompt).toContain('Prefers pnpm');
    expect(prompt).toContain('Uses pnpm, never npm.');
  });

  it('appends a second save by the same agent to the file', async () => {
    const agent = createAgent(mockCwd);

    await run(agent, { title: 'first', summary: 'one' });
    await run(agent, { title: 'second', summary: 'two' });

    const content = mockFs.files.get(`${mockCwd}/MEMORY.md`);
    expect(content).toContain('first');
    expect(content).toContain('second');
  });

  it('saves to the user-level file when the scope is user', async () => {
    configDiscovery.userDir = '/user-memory-tool-test';
    const agent = createAgent(mockCwd);

    await run(agent, {
      title: 'Global',
      summary: 'required to be global',
      scope: ConfigScope.USER,
    });

    expect(mockFs.files.get('/user-memory-tool-test/MEMORY.md')).toContain(
      'required to be global'
    );
    expect(mockFs.files.get(`${mockCwd}/MEMORY.md`)).toBeUndefined();
  });

  it('saves to the project file when the scope is omitted', async () => {
    configDiscovery.userDir = '/user-memory-tool-test';
    const agent = createAgent(mockCwd);

    await run(agent, { title: 'Local', summary: 'project only' });

    expect(mockFs.files.get(`${mockCwd}/MEMORY.md`)).toContain('project only');
    expect(
      mockFs.files.get('/user-memory-tool-test/MEMORY.md')
    ).toBeUndefined();
  });
});

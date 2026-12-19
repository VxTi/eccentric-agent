import type { NotifierChannel } from '../../events';
import { ConfigScope } from '../../config/types';
import type { ToolChannelParams } from '../tool-definition';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgent } from '../../__testutils__';
import {
  fakeFs,
  resetFakeFs,
} from '@eccentric-agent/utils/__testutils__/fake-fs';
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

vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const { fakeNodeFsModule } =
    await import('@eccentric-agent/utils/__testutils__/fake-fs');
  return fakeNodeFsModule(actual);
});

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const { fakeNodeFsPromisesModule } =
    await import('@eccentric-agent/utils/__testutils__/fake-fs');
  return fakeNodeFsPromisesModule(actual);
});

type HandleResult = Awaited<ReturnType<typeof saveMemory.handle>>;

const channel = {
  notify: () => {},
  addInterceptor: () => {},
} as unknown as NotifierChannel<ToolChannelParams>;

const fakeCwd = '/memory-tool-test';

function run(
  agent: Parameters<typeof saveMemory.handle>[0]['agent'],
  input: { title: string; summary: string; scope?: ConfigScope }
): Promise<HandleResult> {
  return Promise.resolve(
    saveMemory.handle({
      input,
      channel,
      signal: new AbortController().signal,
      agent,
    })
  );
}

beforeEach(() => {
  resetFakeFs();
  configDiscovery.baseDir = fakeCwd;
});

describe('save_memory', () => {
  it('stores the memory on the agent and returns it', async () => {
    const agent = createAgent(fakeCwd);
    const result = await run(agent, { title: 'X', summary: 'Y' });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.data).toEqual({ title: 'X', summary: 'Y' });
    expect(agent.memory.memories).toContainEqual({ title: 'X', summary: 'Y' });
  });

  it('accumulates sequential saves in order', async () => {
    const agent = createAgent(fakeCwd);
    await run(agent, { title: 'first', summary: 'one' });
    await run(agent, { title: 'second', summary: 'two' });

    expect(agent.memory.memories.map(m => m.title)).toEqual([
      'first',
      'second',
    ]);
  });

  it('mentions the title in its output string', async () => {
    const agent = createAgent(fakeCwd);
    const result = await run(agent, { title: 'alpha', summary: 'sum' });

    if (!result.ok) throw new Error('expected a successful handle result');
    expect(
      saveMemory.outputToString({
        output: result.data.data,
        channel,
        context: {},
        agent,
      })
    ).toContain('alpha');
  });

  it('does not invalidate the cached system prompt', async () => {
    const promptAgent = createAgent(fakeCwd);
    const before = await promptAgent.getSystemPrompt();

    await promptAgent.memory.save({ title: 'T', summary: 'S' });
    const after = await promptAgent.getSystemPrompt();

    expect(after).toBe(before);
  });
});

describe('save_memory across sessions', () => {
  it('persists the memory to MEMORY.md on disk', async () => {
    const agent = createAgent(fakeCwd);

    await run(agent, {
      title: 'Prefers pnpm',
      summary: 'Uses pnpm, never npm.',
    });

    const content = fakeFs.files.get(`${fakeCwd}/MEMORY.md`);
    expect(content).toContain('Prefers pnpm');
    expect(content).toContain('Uses pnpm, never npm.');
  });

  it('a new agent on the same config dir loads the memory and renders it in the system prompt', async () => {
    const agent = createAgent(fakeCwd);
    await run(agent, {
      title: 'Prefers pnpm',
      summary: 'Uses pnpm, never npm.',
    });

    const agent2 = createAgent(fakeCwd);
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
    const agent = createAgent(fakeCwd);

    await run(agent, { title: 'first', summary: 'one' });
    await run(agent, { title: 'second', summary: 'two' });

    const content = fakeFs.files.get(`${fakeCwd}/MEMORY.md`);
    expect(content).toContain('first');
    expect(content).toContain('second');
  });

  it('saves to the user-level file when the scope is user', async () => {
    configDiscovery.userDir = '/user-memory-tool-test';
    const agent = createAgent(fakeCwd);

    await run(agent, {
      title: 'Global',
      summary: 'required to be global',
      scope: ConfigScope.USER,
    });

    expect(fakeFs.files.get('/user-memory-tool-test/MEMORY.md')).toContain(
      'required to be global'
    );
    expect(fakeFs.files.get(`${fakeCwd}/MEMORY.md`)).toBeUndefined();
  });

  it('saves to the project file when the scope is omitted', async () => {
    configDiscovery.userDir = '/user-memory-tool-test';
    const agent = createAgent(fakeCwd);

    await run(agent, { title: 'Local', summary: 'project only' });

    expect(fakeFs.files.get(`${fakeCwd}/MEMORY.md`)).toContain('project only');
    expect(
      fakeFs.files.get('/user-memory-tool-test/MEMORY.md')
    ).toBeUndefined();
  });
});

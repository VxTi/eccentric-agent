import type { NotifierChannel } from '../../../../lib/events/notifier';
import type { ToolChannelParams } from '../tool-definition';
import { createAgent } from '@__testutils__/agent-fixtures';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { saveMemory } from './memory';

const configDiscovery = vi.hoisted(() => ({
  baseDir: undefined as string | undefined,
}));

vi.mock('../../config-discovery', async () => {
  const { existsSync } = await import('node:fs');
  return {
    getConfigBaseDir: (cwd: string) =>
      cwd === configDiscovery.baseDir ? configDiscovery.baseDir : undefined,
    getMemoryFilePath: (cwd: string) => {
      if (cwd !== configDiscovery.baseDir) return undefined;
      const filePath = `${configDiscovery.baseDir}/MEMORY.md`;
      return existsSync(filePath) ? filePath : undefined;
    },
    getMemorySaveFilePath: (cwd: string) =>
      cwd === configDiscovery.baseDir
        ? `${configDiscovery.baseDir}/MEMORY.md`
        : `${cwd}/.agents/MEMORY.md`,
  };
});

type HandleResult = Awaited<ReturnType<typeof saveMemory.handle>>;

const channel = {
  notify: () => {},
  addInterceptor: () => {},
} as unknown as NotifierChannel<ToolChannelParams>;

async function makeTmpCwd(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'eccentric-memory-tool-'));
}

function run(
  agent: Parameters<typeof saveMemory.handle>[0]['agent'],
  input: { title: string; summary: string }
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

describe('save_memory', () => {
  beforeEach(() => {
    configDiscovery.baseDir = undefined;
  });

  it('stores the memory on the agent and returns it', async () => {
    const cwd = await makeTmpCwd();
    configDiscovery.baseDir = cwd;
    const agent = createAgent(cwd);
    const result = await run(agent, { title: 'X', summary: 'Y' });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.data).toEqual({ title: 'X', summary: 'Y' });
    expect(agent.memory.memories).toContainEqual({ title: 'X', summary: 'Y' });
  });

  it('accumulates sequential saves in order', async () => {
    const cwd = await makeTmpCwd();
    configDiscovery.baseDir = cwd;
    const agent = createAgent(cwd);
    await run(agent, { title: 'first', summary: 'one' });
    await run(agent, { title: 'second', summary: 'two' });

    expect(agent.memory.memories.map(m => m.title)).toEqual([
      'first',
      'second',
    ]);
  });

  it('mentions the title in its output string', async () => {
    const cwd = await makeTmpCwd();
    configDiscovery.baseDir = cwd;
    const agent = createAgent(cwd);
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
    const cwd = await makeTmpCwd();
    configDiscovery.baseDir = cwd;
    const promptAgent = createAgent(cwd);
    const before = await promptAgent.getSystemPrompt();

    await promptAgent.memory.save({ title: 'T', summary: 'S' });
    const after = await promptAgent.getSystemPrompt();

    expect(after).toBe(before);
  });
});

describe('save_memory across sessions', () => {
  beforeEach(() => {
    configDiscovery.baseDir = undefined;
  });

  it('persists the memory to MEMORY.md on disk', async () => {
    const cwd = await makeTmpCwd();
    configDiscovery.baseDir = cwd;
    const agent = createAgent(cwd);

    await run(agent, {
      title: 'Prefers pnpm',
      summary: 'Uses pnpm, never npm.',
    });

    const content = await readFile(join(cwd, 'MEMORY.md'), 'utf-8');
    expect(content).toContain('Prefers pnpm');
    expect(content).toContain('Uses pnpm, never npm.');
  });

  it('a new agent on the same config dir loads the memory and renders it in the system prompt', async () => {
    const cwd = await makeTmpCwd();
    configDiscovery.baseDir = cwd;
    const agent = createAgent(cwd);
    await run(agent, {
      title: 'Prefers pnpm',
      summary: 'Uses pnpm, never npm.',
    });

    const agent2 = createAgent(cwd);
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
    const cwd = await makeTmpCwd();
    configDiscovery.baseDir = cwd;
    const agent = createAgent(cwd);

    await run(agent, { title: 'first', summary: 'one' });
    await run(agent, { title: 'second', summary: 'two' });

    const content = await readFile(join(cwd, 'MEMORY.md'), 'utf-8');
    expect(content).toContain('first');
    expect(content).toContain('second');
  });
});

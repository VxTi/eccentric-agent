import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgent } from '@__testutils__/agent-fixtures';
import { fakeFs, resetFakeFs } from '@__testutils__/fake-fs';
import { AgentMemory } from './agent-memory';

const configDiscovery = vi.hoisted(() => ({
  cwd: undefined as string | undefined,
  baseDir: undefined as string | undefined,
}));

vi.mock('./config-discovery', async () => {
  const { existsSync } = await import('node:fs');
  return {
    getConfigBaseDir: (cwd: string) =>
      cwd === configDiscovery.cwd ? configDiscovery.baseDir : undefined,
    getMemoryFilePath: (cwd: string) => {
      if (
        cwd !== configDiscovery.cwd ||
        configDiscovery.baseDir === undefined
      ) {
        return undefined;
      }
      const filePath = `${configDiscovery.baseDir}/MEMORY.md`;
      return existsSync(filePath) ? filePath : undefined;
    },
    getMemorySaveFilePath: (cwd: string) =>
      cwd === configDiscovery.cwd
        ? `${configDiscovery.baseDir}/MEMORY.md`
        : `${cwd}/.agents/MEMORY.md`,
  };
});

vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const { fakeNodeFsModule } = await import('@__testutils__/fake-fs');
  return fakeNodeFsModule(actual);
});

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const { fakeNodeFsPromisesModule } = await import('@__testutils__/fake-fs');
  return fakeNodeFsPromisesModule(actual);
});

const memoryCwd = '/project';
const memoryDir = '/memory-test';

beforeEach(() => {
  resetFakeFs();
});

describe('AgentMemory', () => {
  it('save stores a memory with title and summary and returns it', async () => {
    const memory = new AgentMemory(memoryCwd);
    await memory.load(`${memoryDir}/MEMORY.md`);
    const saved = await memory.save({ title: 'T', summary: 'S' });

    expect(saved).toEqual({ title: 'T', summary: 'S' });
    expect(memory.memories).toEqual([{ title: 'T', summary: 'S' }]);
  });

  it('memories returns all saved memories in insertion order', async () => {
    const memory = new AgentMemory(memoryCwd);
    await memory.load(`${memoryDir}/MEMORY.md`);
    await memory.save({ title: 'first', summary: 'one' });
    await memory.save({ title: 'second', summary: 'two' });
    await memory.save({ title: 'third', summary: 'three' });

    expect(memory.memories.map(m => m.title)).toEqual([
      'first',
      'second',
      'third',
    ]);
  });

  it('isEmpty is true initially and false after a save', async () => {
    const memory = new AgentMemory(memoryCwd);
    await memory.load(`${memoryDir}/MEMORY.md`);
    expect(memory.isEmpty).toBe(true);

    await memory.save({ title: 'T', summary: 'S' });
    expect(memory.isEmpty).toBe(false);
  });

  it('save creates the .agents directory and MEMORY.md when they do not exist', async () => {
    const filePath = `${memoryDir}/.agents/MEMORY.md`;

    const memory = new AgentMemory(memoryCwd);
    await memory.load(filePath);
    await memory.save({
      title: 'Architecture',
      summary: 'Use hexagonal design',
    });

    expect(fakeFs.mkdir).toHaveBeenCalledWith(
      `${memoryDir}/.agents`,
      expect.objectContaining({ recursive: true })
    );
    expect(fakeFs.files.get(filePath)).toContain('Architecture');
    expect(fakeFs.files.get(filePath)).toContain('Use hexagonal design');
  });

  it('loads previously saved memories when constructed on the same file path', async () => {
    const filePath = `${memoryDir}/.agents/MEMORY.md`;

    const first = new AgentMemory(memoryCwd);
    await first.load(filePath);
    await first.save({ title: 'first', summary: 'one' });
    await first.save({ title: 'second', summary: 'two' });

    const second = new AgentMemory(memoryCwd);
    await second.load(filePath);
    expect(second.memories).toEqual([
      { title: 'first', summary: 'one' },
      { title: 'second', summary: 'two' },
    ]);
  });

  it('a missing file yields an empty store and does not throw', async () => {
    const memory = new AgentMemory(memoryCwd);
    await memory.load(`${memoryDir}/nope/MEMORY.md`);

    expect(memory.memories).toEqual([]);
    expect(memory.isEmpty).toBe(true);
  });

  it('an undiscovered config dir yields an empty store and does not throw', async () => {
    const memory = new AgentMemory(memoryCwd);
    await memory.load();

    expect(memory.memories).toEqual([]);
    expect(memory.isEmpty).toBe(true);
  });

  it('skips malformed lines and parses valid memory lines', async () => {
    const filePath = `${memoryDir}/.agents/MEMORY.md`;
    fakeFs.files.set(
      filePath,
      '# Memory\n\n- A: one\ngarbage line\n- B: two\n'
    );

    const memory = new AgentMemory(memoryCwd);
    await memory.load(filePath);

    expect(memory.memories).toEqual([
      { title: 'A', summary: 'one' },
      { title: 'B', summary: 'two' },
    ]);
  });
});

describe('Agent.memory', () => {
  const configDir = '/memory-config';

  beforeEach(() => {
    configDiscovery.cwd = configDir;
    configDiscovery.baseDir = configDir;
  });

  it('returns an AgentMemory instance', () => {
    const agent = createAgent(configDir);

    expect(agent.memory).toBeInstanceOf(AgentMemory);
  });

  it('shares persisted memories with a later agent on the same config dir', async () => {
    const first = createAgent(configDir);
    await first.loadMemories();

    await first.memory.save({ title: 'T', summary: 'S' });

    const second = createAgent(configDir);
    await second.loadMemories();
    expect(second.memory).not.toBe(first.memory);
    expect(second.memory.isEmpty).toBe(false);
    expect(second.memory.memories).toEqual([{ title: 'T', summary: 'S' }]);
  });

  it('persists memories to MEMORY.md in the discovered config dir', async () => {
    const agent = createAgent(configDir);
    await agent.loadMemories();

    await agent.memory.save({
      title: 'Persisted',
      summary: 'survives restarts',
    });

    const content = fakeFs.files.get(`${configDir}/MEMORY.md`);
    expect(content).toContain('Persisted');
  });
});

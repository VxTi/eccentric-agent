import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { AgentMemory } from './agent-memory';
import { createAgent } from '@__testutils__/agent-fixtures';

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

const memoryCwd = '/project';

async function makeTmpDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'eccentric-memory-'));
}

describe('AgentMemory', () => {
  it('save stores a memory with title and summary and returns it', async () => {
    const memory = new AgentMemory(memoryCwd);
    await memory.load(join(await makeTmpDir(), 'MEMORY.md'));
    const saved = await memory.save({ title: 'T', summary: 'S' });

    expect(saved).toEqual({ title: 'T', summary: 'S' });
    expect(memory.memories).toEqual([{ title: 'T', summary: 'S' }]);
  });

  it('memories returns all saved memories in insertion order', async () => {
    const memory = new AgentMemory(memoryCwd);
    await memory.load(join(await makeTmpDir(), 'MEMORY.md'));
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
    await memory.load(join(await makeTmpDir(), 'MEMORY.md'));
    expect(memory.isEmpty).toBe(true);

    await memory.save({ title: 'T', summary: 'S' });
    expect(memory.isEmpty).toBe(false);
  });

  it('save creates the .agents directory and MEMORY.md when they do not exist', async () => {
    const tmpDir = await makeTmpDir();
    const filePath = join(tmpDir, '.agents', 'MEMORY.md');

    const memory = new AgentMemory(memoryCwd);
    await memory.load(filePath);
    await memory.save({
      title: 'Architecture',
      summary: 'Use hexagonal design',
    });

    const content = await readFile(filePath, 'utf-8');
    expect(content).toContain('Architecture');
    expect(content).toContain('Use hexagonal design');
  });

  it('loads previously saved memories when constructed on the same file path', async () => {
    const filePath = join(await makeTmpDir(), '.agents', 'MEMORY.md');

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
    await memory.load(join(await makeTmpDir(), 'nope', 'MEMORY.md'));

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
    const filePath = join(await makeTmpDir(), '.agents', 'MEMORY.md');
    await mkdir(join(filePath, '..'), { recursive: true });
    await writeFile(
      filePath,
      '# Memory\n\n- A: one\ngarbage line\n- B: two\n',
      'utf-8'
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
  it('returns an AgentMemory instance', () => {
    const agent = createAgent();

    expect(agent.memory).toBeInstanceOf(AgentMemory);
  });

  it('shares persisted memories with a later agent on the same config dir', async () => {
    const tmpDir = await makeTmpDir();
    configDiscovery.cwd = tmpDir;
    configDiscovery.baseDir = tmpDir;
    const first = createAgent(tmpDir);
    await first.loadMemories();

    await first.memory.save({ title: 'T', summary: 'S' });

    const second = createAgent(tmpDir);
    await second.loadMemories();
    expect(second.memory).not.toBe(first.memory);
    expect(second.memory.isEmpty).toBe(false);
    expect(second.memory.memories).toEqual([{ title: 'T', summary: 'S' }]);
  });

  it('persists memories to MEMORY.md in the discovered config dir', async () => {
    const tmpDir = await makeTmpDir();
    configDiscovery.cwd = tmpDir;
    configDiscovery.baseDir = tmpDir;
    const agent = createAgent(tmpDir);
    await agent.loadMemories();

    await agent.memory.save({
      title: 'Persisted',
      summary: 'survives restarts',
    });

    const filePath = join(tmpDir, 'MEMORY.md');
    const content = await readFile(filePath, 'utf-8');
    expect(content).toContain('Persisted');
  });
});

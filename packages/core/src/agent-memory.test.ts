import { createAgent } from './__testutils__/agent-fixtures';
import {
  fakeFs,
  resetFakeFs,
} from '@eccentric-agent/utils/__testutils__/fake-fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentMemory } from './agent-memory';
import { ConfigScope } from './config/types';

const configDiscovery = vi.hoisted(() => ({
  cwd: undefined as string | undefined,
  baseDir: undefined as string | undefined,
  userDir: undefined as string | undefined,
}));

vi.mock('./config/discovery', async () => {
  const { existsSync } = await import('node:fs');

  const memoryPathIn = (dir: string | undefined) => {
    if (dir === undefined) return undefined;
    const filePath = `${dir}/MEMORY.md`;
    return existsSync(filePath) ? filePath : undefined;
  };
  return {
    getMemoryFilePaths: (cwd: string) =>
      cwd === configDiscovery.cwd
        ? {
            user: memoryPathIn(configDiscovery.userDir),
            project: memoryPathIn(configDiscovery.baseDir),
          }
        : {},
    getMemorySaveFilePath: (cwd: string, scope?: string) =>
      scope === 'user'
        ? `${configDiscovery.userDir ?? '/user-home/.agents'}/MEMORY.md`
        : cwd === configDiscovery.cwd && configDiscovery.baseDir !== undefined
          ? `${configDiscovery.baseDir}/MEMORY.md`
          : `${cwd}/.agents/MEMORY.md`,
  };
});

vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const { fakeNodeFsModule } = await import(
    '@eccentric-agent/utils/__testutils__/fake-fs'
  );
  return fakeNodeFsModule(actual);
});

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const { fakeNodeFsPromisesModule } = await import(
    '@eccentric-agent/utils/__testutils__/fake-fs'
  );
  return fakeNodeFsPromisesModule(actual);
});

const memoryCwd = '/project';
const memoryDir = '/memory-test';
const userMemoryDir = '/user-memory-test';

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

  it('updates a memory whose summary contains colons instead of duplicating it', async () => {
    const filePath = `${memoryDir}/.agents/MEMORY.md`;
    fakeFs.files.set(
      filePath,
      '# Memory\n\n- Fake fs: use it: standing instruction for all tests\n'
    );

    const memory = new AgentMemory(memoryCwd);
    await memory.load(filePath);
    await memory.save({
      title: 'Fake fs',
      summary: 'use it: updated instruction',
    });

    expect(memory.memories).toEqual([
      { title: 'Fake fs', summary: 'use it: updated instruction' },
    ]);
    const content = fakeFs.files.get(filePath);
    expect(content?.match(/^- Fake fs:/gm)).toHaveLength(1);
    expect(content).toContain('updated instruction');
    expect(content).not.toContain('standing instruction');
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

describe('AgentMemory across config levels', () => {
  beforeEach(() => {
    configDiscovery.cwd = memoryCwd;
    configDiscovery.baseDir = memoryDir;
    configDiscovery.userDir = userMemoryDir;
  });

  it('aggregates user-level and project-level memories', async () => {
    fakeFs.files.set(
      `${userMemoryDir}/MEMORY.md`,
      '# Memory\n\n- Global: yes\n'
    );
    fakeFs.files.set(
      `${memoryDir}/MEMORY.md`,
      '# Memory\n\n- Local: also yes\n'
    );

    const memory = new AgentMemory(memoryCwd);
    await memory.load();

    expect(memory.memories).toEqual([
      { title: 'Global', summary: 'yes' },
      { title: 'Local', summary: 'also yes' },
    ]);
  });

  it('a project memory replaces a user memory with the same title', async () => {
    fakeFs.files.set(
      `${userMemoryDir}/MEMORY.md`,
      '# Memory\n\n- Dup: user version\n'
    );
    fakeFs.files.set(
      `${memoryDir}/MEMORY.md`,
      '# Memory\n\n- Dup: project version\n'
    );

    const memory = new AgentMemory(memoryCwd);
    await memory.load();

    expect(memory.memories).toEqual([
      { title: 'Dup', summary: 'project version' },
    ]);
  });

  it('a user-scoped save writes only the user file', async () => {
    fakeFs.files.set(`${memoryDir}/MEMORY.md`, '# Memory\n\n- Local: kept\n');

    const memory = new AgentMemory(memoryCwd);
    await memory.load();
    await memory.save(
      { title: 'Global', summary: 'for every project' },
      { scope: ConfigScope.USER }
    );

    expect(fakeFs.files.get(`${userMemoryDir}/MEMORY.md`)).toContain('Global');
    expect(fakeFs.files.get(`${memoryDir}/MEMORY.md`)).toBe(
      '# Memory\n\n- Local: kept\n'
    );
  });

  it('a project-scoped save does not copy user memories into the project file', async () => {
    fakeFs.files.set(
      `${userMemoryDir}/MEMORY.md`,
      '# Memory\n\n- Global: yes\n'
    );

    const memory = new AgentMemory(memoryCwd);
    await memory.load();
    await memory.save({ title: 'Local', summary: 'project only' });

    const projectContent = fakeFs.files.get(`${memoryDir}/MEMORY.md`);
    expect(projectContent).toContain('Local');
    expect(projectContent).not.toContain('Global');
  });

  it('updating a memory to the user scope removes it from the project file', async () => {
    fakeFs.files.set(
      `${memoryDir}/MEMORY.md`,
      '# Memory\n\n- Local: stale summary\n- Other: kept\n'
    );

    const memory = new AgentMemory(memoryCwd);
    await memory.load();
    await memory.save(
      { title: 'Local', summary: 'fresh summary' },
      { scope: ConfigScope.USER }
    );

    expect(fakeFs.files.get(`${userMemoryDir}/MEMORY.md`)).toContain(
      'fresh summary'
    );
    const projectContent = fakeFs.files.get(`${memoryDir}/MEMORY.md`);
    expect(projectContent).not.toContain('Local');
    expect(projectContent).toContain('Other: kept');
  });

  it('updating a memory to the project scope removes it from the user file', async () => {
    fakeFs.files.set(
      `${userMemoryDir}/MEMORY.md`,
      '# Memory\n\n- Global: stale summary\n- Other: kept\n'
    );

    const memory = new AgentMemory(memoryCwd);
    await memory.load();
    await memory.save({ title: 'Global', summary: 'fresh summary' });

    expect(fakeFs.files.get(`${memoryDir}/MEMORY.md`)).toContain(
      'fresh summary'
    );
    const userContent = fakeFs.files.get(`${userMemoryDir}/MEMORY.md`);
    expect(userContent).not.toContain('Global');
    expect(userContent).toContain('Other: kept');
  });

  it('re-saving a memory with the same title replaces its summary on disk', async () => {
    const memory = new AgentMemory(memoryCwd);
    await memory.load();
    await memory.save({ title: 'T', summary: 'old' });
    await memory.save({ title: 'T', summary: 'new' });

    const content = fakeFs.files.get(`${memoryDir}/MEMORY.md`);
    expect(content).toContain('T: new');
    expect(content).not.toContain('old');
    expect(content?.match(/^- T:/gm)).toHaveLength(1);
  });

  it('bootstraps the user save path when no user memory file exists', async () => {
    const memory = new AgentMemory(memoryCwd);
    await memory.load();
    await memory.save(
      { title: 'Global', summary: 'first global memory' },
      { scope: ConfigScope.USER }
    );

    expect(fakeFs.files.get(`${userMemoryDir}/MEMORY.md`)).toContain(
      'first global memory'
    );
  });
});

describe('Agent.memory', () => {
  const configDir = '/memory-config';

  beforeEach(() => {
    configDiscovery.cwd = configDir;
    configDiscovery.baseDir = configDir;
    configDiscovery.userDir = undefined;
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

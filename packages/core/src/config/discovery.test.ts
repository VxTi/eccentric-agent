import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fakeFs,
  resetFakeFs,
} from '@eccentric-agent/utils/__testutils__/fake-fs';

vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const { fakeNodeFsModule } =
    await import('@eccentric-agent/utils/__testutils__/fake-fs');
  return fakeNodeFsModule(actual);
});

import {
  getLspFilePaths,
  getMcpFilePaths,
  getMemoryFilePaths,
  getMemorySaveFilePath,
  getSkillsRootDirPaths,
} from './discovery';
import { ConfigScope } from './types';

const testCwd = '/project';
const homeDir = os.homedir();

beforeEach(() => {
  resetFakeFs();
});

describe('scoped config discovery', () => {
  it('prefers .agents over .claude within a level', () => {
    ['.agents', '.claude'].forEach(dirname => {
      fakeFs.directories.add(path.join(testCwd, dirname));
      fakeFs.files.set(path.join(testCwd, dirname, 'mcp.json'), '{}');
    });

    expect(getMcpFilePaths(testCwd).project).toBe(
      path.join(testCwd, '.agents', 'mcp.json')
    );
  });

  it('falls back to .claude when .agents is missing', () => {
    fakeFs.directories.add(path.join(testCwd, '.claude'));
    fakeFs.files.set(path.join(testCwd, '.claude', 'mcp.json'), '{}');

    expect(getMcpFilePaths(testCwd).project).toBe(
      path.join(testCwd, '.claude', 'mcp.json')
    );
  });

  it('resolves user-level and project-level entries independently', () => {
    fakeFs.directories.add(path.join(testCwd, '.agents'));
    fakeFs.files.set(path.join(testCwd, '.agents', 'mcp.json'), '{}');
    fakeFs.directories.add(path.join(homeDir, '.claude'));
    fakeFs.files.set(path.join(homeDir, '.claude', 'mcp.json'), '{}');

    const paths = getMcpFilePaths(testCwd);

    expect(paths.user).toBe(path.join(homeDir, '.claude', 'mcp.json'));
    expect(paths.project).toBe(path.join(testCwd, '.agents', 'mcp.json'));
  });

  it('leaves a level undefined when its entry is missing', () => {
    fakeFs.directories.add(path.join(testCwd, '.agents'));
    fakeFs.files.set(path.join(testCwd, '.agents', 'MEMORY.md'), '');

    const paths = getMcpFilePaths(testCwd);

    expect(paths.user).toBeUndefined();
    expect(paths.project).toBeUndefined();
  });

  it('requires the skills directory to exist inside a discovered root', () => {
    fakeFs.directories.add(path.join(testCwd, '.agents'));
    fakeFs.directories.add(path.join(homeDir, '.agents'));
    fakeFs.directories.add(path.join(testCwd, '.agents', 'skills'));

    const paths = getSkillsRootDirPaths(testCwd);

    expect(paths.project).toBe(path.join(testCwd, '.agents', 'skills'));
    expect(paths.user).toBeUndefined();
  });

  it('resolves lsp.json paths for both levels', () => {
    fakeFs.directories.add(path.join(testCwd, '.agents'));
    fakeFs.files.set(path.join(testCwd, '.agents', 'lsp.json'), '{}');
    fakeFs.directories.add(path.join(homeDir, '.agents'));
    fakeFs.files.set(path.join(homeDir, '.agents', 'lsp.json'), '{}');

    const paths = getLspFilePaths(testCwd);

    expect(paths.user).toBe(path.join(homeDir, '.agents', 'lsp.json'));
    expect(paths.project).toBe(path.join(testCwd, '.agents', 'lsp.json'));
  });

  it('resolves memory file paths for both levels', () => {
    fakeFs.directories.add(path.join(testCwd, '.agents'));
    fakeFs.files.set(path.join(testCwd, '.agents', 'MEMORY.md'), '');
    fakeFs.directories.add(path.join(homeDir, '.agents'));
    fakeFs.files.set(path.join(homeDir, '.agents', 'MEMORY.md'), '');

    const paths = getMemoryFilePaths(testCwd);

    expect(paths.user).toBe(path.join(homeDir, '.agents', 'MEMORY.md'));
    expect(paths.project).toBe(path.join(testCwd, '.agents', 'MEMORY.md'));
  });
});

describe('getMemorySaveFilePath', () => {
  it('bootstraps the project-level save path under the cwd', () => {
    expect(getMemorySaveFilePath(testCwd)).toBe(
      path.join(testCwd, '.agents', 'MEMORY.md')
    );
  });

  it('uses an existing project config root', () => {
    fakeFs.directories.add(path.join(testCwd, '.claude'));

    expect(getMemorySaveFilePath(testCwd)).toBe(
      path.join(testCwd, '.claude', 'MEMORY.md')
    );
  });

  it('bootstraps the user-level save path under the home directory', () => {
    expect(getMemorySaveFilePath(testCwd, ConfigScope.USER)).toBe(
      path.join(homeDir, '.agents', 'MEMORY.md')
    );
  });

  it('uses an existing user config root for user-scoped saves', () => {
    fakeFs.directories.add(path.join(homeDir, '.claude'));

    expect(getMemorySaveFilePath(testCwd, ConfigScope.USER)).toBe(
      path.join(homeDir, '.claude', 'MEMORY.md')
    );
  });
});

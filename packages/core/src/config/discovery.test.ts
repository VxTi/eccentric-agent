import { TEST_CWD, TEST_HOME_CWD } from '@eccentric-agent/utils';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  mockFs,
  resetMockFs,
} from '@eccentric-agent/utils/__testutils__/mock-fs';

import {
  getLspFilePaths,
  getMcpFilePaths,
  getMemoryFilePaths,
  getMemorySaveFilePath,
  getSkillsRootDirPaths,
  MEMORY_FILE_NAME,
} from './discovery';
import { ConfigScope } from './types';

vi.mock('node:os', async importOriginal => ({
  ...(await importOriginal<typeof import('node:os')>()),
  default: {
    homedir: () => TEST_HOME_CWD,
  },
}));

beforeEach(() => {
  resetMockFs();
});

describe('scoped config discovery', () => {
  it('prefers .agents over .claude within a level', () => {
    ['.agents', '.claude'].forEach(dirname => {
      mockFs.directories.add(path.join(TEST_CWD, dirname));
      mockFs.files.set(path.join(TEST_CWD, dirname, 'mcp.json'), '{}');
    });

    expect(getMcpFilePaths(TEST_CWD).project).toBe(
      path.join(TEST_CWD, '.agents', 'mcp.json')
    );
  });

  it('falls back to .claude when .agents is missing', () => {
    mockFs.directories.add(path.join(TEST_CWD, '.claude'));
    mockFs.files.set(path.join(TEST_CWD, '.claude', 'mcp.json'), '{}');

    expect(getMcpFilePaths(TEST_CWD).project).toBe(
      path.join(TEST_CWD, '.claude', 'mcp.json')
    );
  });

  it('resolves user-level and project-level entries independently', () => {
    mockFs.directories.add(path.join(TEST_CWD, '.agents'));
    mockFs.files.set(path.join(TEST_CWD, '.agents', 'mcp.json'), '{}');
    mockFs.directories.add(path.join(TEST_HOME_CWD, '.claude'));
    mockFs.files.set(path.join(TEST_HOME_CWD, '.claude', 'mcp.json'), '{}');

    const paths = getMcpFilePaths(TEST_CWD);

    expect(paths.user).toBe(path.join(TEST_HOME_CWD, '.claude', 'mcp.json'));
    expect(paths.project).toBe(path.join(TEST_CWD, '.agents', 'mcp.json'));
  });

  it('leaves a level undefined when its entry is missing', () => {
    mockFs.directories.add(path.join(TEST_CWD, '.agents'));
    mockFs.files.set(path.join(TEST_CWD, '.agents', 'MEMORY.md'), '');

    const paths = getMcpFilePaths(TEST_CWD);

    expect(paths.user).toBeUndefined();
    expect(paths.project).toBeUndefined();
  });

  it('requires the skills directory to exist inside a discovered root', () => {
    mockFs.directories.add(path.join(TEST_CWD, '.agents'));
    mockFs.directories.add(path.join(TEST_HOME_CWD, '.agents'));
    mockFs.directories.add(path.join(TEST_CWD, '.agents', 'skills'));

    const paths = getSkillsRootDirPaths(TEST_CWD);

    expect(paths.project).toBe(path.join(TEST_CWD, '.agents', 'skills'));
    expect(paths.user).toBeUndefined();
  });

  it('resolves lsp.json paths for both levels', () => {
    mockFs.directories.add(path.join(TEST_CWD, '.agents'));
    mockFs.files.set(path.join(TEST_CWD, '.agents', 'lsp.json'), '{}');
    mockFs.directories.add(path.join(TEST_HOME_CWD, '.agents'));
    mockFs.files.set(path.join(TEST_HOME_CWD, '.agents', 'lsp.json'), '{}');

    const paths = getLspFilePaths(TEST_CWD);

    expect(paths.user).toBe(path.join(TEST_HOME_CWD, '.agents', 'lsp.json'));
    expect(paths.project).toBe(path.join(TEST_CWD, '.agents', 'lsp.json'));
  });

  it('resolves memory file paths for both levels', () => {
    const userDir = path.join(TEST_HOME_CWD, '.agents');
    const projectDir = path.join(TEST_CWD, '.agents');

    const userMemoryFile = path.join(userDir, MEMORY_FILE_NAME);
    const projectMemoryFile = path.join(projectDir, MEMORY_FILE_NAME);

    mockFs.directories.add(projectDir);
    mockFs.files.set(projectMemoryFile, '');

    mockFs.directories.add(userDir);
    mockFs.files.set(userMemoryFile, '');

    const paths = getMemoryFilePaths(TEST_CWD);

    expect(paths.user).toBe(userMemoryFile);
    expect(paths.project).toBe(projectMemoryFile);
  });
});

describe('getMemorySaveFilePath', () => {
  it('bootstraps the project-level save path under the cwd', () => {
    expect(getMemorySaveFilePath(TEST_CWD)).toBe(
      path.join(TEST_CWD, '.agents', MEMORY_FILE_NAME)
    );
  });

  it('uses an existing project config root', () => {
    mockFs.directories.add(path.join(TEST_CWD, '.claude'));

    expect(getMemorySaveFilePath(TEST_CWD)).toBe(
      path.join(TEST_CWD, '.claude', MEMORY_FILE_NAME)
    );
  });

  it('bootstraps the user-level save path under the home directory', () => {
    expect(getMemorySaveFilePath(TEST_CWD, ConfigScope.USER)).toBe(
      path.join(TEST_HOME_CWD, '.agents', MEMORY_FILE_NAME)
    );
  });

  it('uses an existing user config root for user-scoped saves', () => {
    mockFs.directories.add(path.join(TEST_HOME_CWD, '.claude'));

    expect(getMemorySaveFilePath(TEST_CWD, ConfigScope.USER)).toBe(
      path.join(TEST_HOME_CWD, '.claude', MEMORY_FILE_NAME)
    );
  });
});

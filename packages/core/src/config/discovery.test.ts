import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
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
} from './discovery';
import { ConfigScope } from './types';

const testCwd = '/project';
const homeDir = os.homedir();

beforeEach(() => {
  resetMockFs();
});

describe('scoped config discovery', () => {
  it('prefers .agents over .claude within a level', () => {
    ['.agents', '.claude'].forEach(dirname => {
      mockFs.directories.add(path.join(testCwd, dirname));
      mockFs.files.set(path.join(testCwd, dirname, 'mcp.json'), '{}');
    });

    expect(getMcpFilePaths(testCwd).project).toBe(
      path.join(testCwd, '.agents', 'mcp.json')
    );
  });

  it('falls back to .claude when .agents is missing', () => {
    mockFs.directories.add(path.join(testCwd, '.claude'));
    mockFs.files.set(path.join(testCwd, '.claude', 'mcp.json'), '{}');

    expect(getMcpFilePaths(testCwd).project).toBe(
      path.join(testCwd, '.claude', 'mcp.json')
    );
  });

  it('resolves user-level and project-level entries independently', () => {
    mockFs.directories.add(path.join(testCwd, '.agents'));
    mockFs.files.set(path.join(testCwd, '.agents', 'mcp.json'), '{}');
    mockFs.directories.add(path.join(homeDir, '.claude'));
    mockFs.files.set(path.join(homeDir, '.claude', 'mcp.json'), '{}');

    const paths = getMcpFilePaths(testCwd);

    expect(paths.user).toBe(path.join(homeDir, '.claude', 'mcp.json'));
    expect(paths.project).toBe(path.join(testCwd, '.agents', 'mcp.json'));
  });

  it('leaves a level undefined when its entry is missing', () => {
    mockFs.directories.add(path.join(testCwd, '.agents'));
    mockFs.files.set(path.join(testCwd, '.agents', 'MEMORY.md'), '');

    const paths = getMcpFilePaths(testCwd);

    expect(paths.user).toBeUndefined();
    expect(paths.project).toBeUndefined();
  });

  it('requires the skills directory to exist inside a discovered root', () => {
    mockFs.directories.add(path.join(testCwd, '.agents'));
    mockFs.directories.add(path.join(homeDir, '.agents'));
    mockFs.directories.add(path.join(testCwd, '.agents', 'skills'));

    const paths = getSkillsRootDirPaths(testCwd);

    expect(paths.project).toBe(path.join(testCwd, '.agents', 'skills'));
    expect(paths.user).toBeUndefined();
  });

  it('resolves lsp.json paths for both levels', () => {
    mockFs.directories.add(path.join(testCwd, '.agents'));
    mockFs.files.set(path.join(testCwd, '.agents', 'lsp.json'), '{}');
    mockFs.directories.add(path.join(homeDir, '.agents'));
    mockFs.files.set(path.join(homeDir, '.agents', 'lsp.json'), '{}');

    const paths = getLspFilePaths(testCwd);

    expect(paths.user).toBe(path.join(homeDir, '.agents', 'lsp.json'));
    expect(paths.project).toBe(path.join(testCwd, '.agents', 'lsp.json'));
  });

  it('resolves memory file paths for both levels', () => {
    mockFs.directories.add(path.join(testCwd, '.agents'));
    mockFs.files.set(path.join(testCwd, '.agents', 'MEMORY.md'), '');
    mockFs.directories.add(path.join(homeDir, '.agents'));
    mockFs.files.set(path.join(homeDir, '.agents', 'MEMORY.md'), '');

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
    mockFs.directories.add(path.join(testCwd, '.claude'));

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
    mockFs.directories.add(path.join(homeDir, '.claude'));

    expect(getMemorySaveFilePath(testCwd, ConfigScope.USER)).toBe(
      path.join(homeDir, '.claude', 'MEMORY.md')
    );
  });
});

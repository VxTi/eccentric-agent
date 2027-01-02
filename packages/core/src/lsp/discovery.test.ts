import { TEST_CWD, TEST_HOME_CWD } from '@eccentric-agent/utils';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  mockFs,
  resetMockFs,
} from '@eccentric-agent/utils/__testutils__/mock-fs';
import { LSP_FILE_NAME } from '../config/discovery';
import { discoverLspServers, resolveCommandPath } from './discovery';
import { type LspServerConfig } from './models';

vi.mock('node:os', async importOriginal => ({
  ...(await importOriginal<typeof import('node:os')>()),
  default: {
    homedir: () => TEST_HOME_CWD,
  },
}));

const projectLspPath = path.join(TEST_CWD, '.agents', LSP_FILE_NAME);
const userLspPath = path.join(TEST_HOME_CWD, '.agents', LSP_FILE_NAME);
const claudeLspPath = path.join(TEST_CWD, '.claude', LSP_FILE_NAME);

beforeEach(() => {
  resetMockFs();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

function writeLspConfig(
  filePath: string,
  servers: Partial<Record<string, LspServerConfig>>
): void {
  mockFs.directories.add(path.dirname(filePath));
  mockFs.files.set(filePath, JSON.stringify({ languageServers: servers }));
}

describe('discoverLspServers', () => {
  it('reads language servers from the project lsp.json', async () => {
    writeLspConfig(projectLspPath, {
      gopls: { command: 'gopls', args: ['serve'] },
    });

    const result = await discoverLspServers(TEST_CWD);

    expect(result.servers.get('gopls')).toEqual({
      name: 'gopls',
      command: 'gopls',
      args: ['serve'],
      sourcePath: projectLspPath,
    });
    expect(result.failures).toEqual([]);
    expect(result.disabled).toEqual([]);
  });

  it('reads the project config first over the user config so project definitions win by name', async () => {
    writeLspConfig(userLspPath, {
      typescript: { command: 'user-tsserver' },
      pyright: { command: 'pyright' },
    });
    writeLspConfig(projectLspPath, {
      typescript: { command: 'project-tsserver', args: ['--stdio'] },
    });

    const result = await discoverLspServers(TEST_CWD);
    const typescript = result.servers.get('typescript');

    expect(typescript).toEqual({
      name: 'typescript',
      command: 'project-tsserver',
      args: ['--stdio'],
      sourcePath: projectLspPath,
    });
    expect(result.servers.has('pyright')).toBe(true);
  });

  it('falls back to .claude when .agents is missing', async () => {
    writeLspConfig(claudeLspPath, { gopls: { command: 'gopls' } });

    const result = await discoverLspServers(TEST_CWD);

    expect(result.servers.get('gopls')?.sourcePath).toBe(claudeLspPath);
  });

  it('returns no failures or disabled entries when no config file exists', async () => {
    const result = await discoverLspServers(TEST_CWD);

    expect(result.failures).toEqual([]);
    expect(result.disabled).toEqual([]);
    expect(result.servers.size).toBe(0);
  });

  it('collects a failure entry for invalid JSON', async () => {
    mockFs.directories.add(path.dirname(projectLspPath));
    mockFs.files.set(projectLspPath, 'not json');

    const result = await discoverLspServers(TEST_CWD);

    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]).toMatchObject({
      name: projectLspPath,
      sourcePath: projectLspPath,
    });
  });

  it('collects a failure entry for a server entry failing validation', async () => {
    writeLspConfig(projectLspPath, {
      broken: { args: ['--stdio'] } as never,
      healthy: { command: 'gopls' },
    });

    const result = await discoverLspServers(TEST_CWD);

    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]).toMatchObject({
      name: 'broken',
      sourcePath: projectLspPath,
    });
    expect(result.servers.keys().toArray()).toEqual(['healthy']);
  });

  it('lets a config entry override the built-in typescript server', async () => {
    writeLspConfig(projectLspPath, {
      typescript: { command: 'custom-tsserver', args: ['--stdio'] },
    });

    const result = await discoverLspServers(TEST_CWD);
    const typescriptServer = result.servers.get('typescript');

    expect(typescriptServer).toMatchObject({
      command: 'custom-tsserver',
      sourcePath: projectLspPath,
    });
  });

  it('reports a disabled built-in and drops it from the servers', async () => {
    writeLspConfig(projectLspPath, {
      typescript: { command: 'typescript-language-server', disabled: true },
    });

    const result = await discoverLspServers(TEST_CWD);

    expect(result.disabled).toEqual([
      { name: 'typescript', sourcePath: projectLspPath },
    ]);
    expect(result.servers.size).toBe(0);
  });
});

describe('resolveCommandPath', () => {
  it('resolves a binary in the cwd node_modules/.bin', () => {
    const binPath = path.join(TEST_CWD, 'node_modules', '.bin', 'tsserver');
    mockFs.directories.add(path.join(TEST_CWD, 'node_modules', '.bin'));
    mockFs.files.set(binPath, '');

    expect(resolveCommandPath('tsserver', TEST_CWD)).toBe(binPath);
  });

  it('walks up parent directories looking for node_modules/.bin', () => {
    const nestedCwd = path.join(TEST_CWD, 'packages', 'app');
    const binPath = path.join(TEST_CWD, 'node_modules', '.bin', 'tsserver');
    mockFs.directories.add(binPath.slice(0, binPath.lastIndexOf('/')));
    mockFs.files.set(binPath, '');

    expect(resolveCommandPath('tsserver', nestedCwd)).toBe(binPath);
  });

  it('falls back to directories on the PATH env var', () => {
    vi.stubEnv('PATH', '/mock-tools');
    mockFs.files.set('/mock-tools/gopls', '');

    expect(resolveCommandPath('gopls', TEST_CWD)).toBe(
      path.join('/mock-tools', 'gopls')
    );
  });

  it('counts an absolute command that exists on disk', () => {
    mockFs.files.set('/opt/bin/gopls', '');

    expect(resolveCommandPath('/opt/bin/gopls', TEST_CWD)).toBe(
      '/opt/bin/gopls'
    );
  });

  it('returns undefined when the command cannot be resolved', () => {
    vi.stubEnv('PATH', '/mock-tools');

    expect(resolveCommandPath('missing-server', TEST_CWD)).toBeUndefined();
  });
});

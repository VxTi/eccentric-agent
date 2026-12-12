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

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const { fakeNodeFsPromisesModule } =
    await import('@eccentric-agent/utils/__testutils__/fake-fs');
  return fakeNodeFsPromisesModule(actual);
});

import { discoverLspServers, resolveCommandPath } from './discovery';

const testCwd = '/project';
const projectLspPath = path.join(testCwd, '.agents', 'lsp.json');
const userHome = os.homedir();
const userLspPath = path.join(userHome, '.agents', 'lsp.json');
const claudeLspPath = path.join(testCwd, '.claude', 'lsp.json');

beforeEach(() => {
  resetFakeFs();
});

function writeLspConfig(filePath: string, servers: unknown): void {
  fakeFs.directories.add(path.dirname(filePath));
  fakeFs.files.set(filePath, JSON.stringify({ languageServers: servers }));
}

describe('discoverLspServers', () => {
  it('reads language servers from the project lsp.json', async () => {
    writeLspConfig(projectLspPath, {
      gopls: { command: 'gopls', args: ['serve'] },
    });

    const result = await discoverLspServers(testCwd);

    expect(result.servers).toContainEqual({
      name: 'gopls',
      definition: {
        name: 'gopls',
        command: 'gopls',
        args: ['serve'],
        sourcePath: projectLspPath,
      },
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

    const result = await discoverLspServers(testCwd);
    const typescript = result.servers.find(
      server => server.name === 'typescript'
    );

    expect(typescript).toEqual({
      name: 'typescript',
      definition: {
        name: 'typescript',
        command: 'project-tsserver',
        args: ['--stdio'],
        sourcePath: projectLspPath,
      },
      sourcePath: projectLspPath,
    });
    expect(result.servers).toContainEqual(
      expect.objectContaining({ name: 'pyright' })
    );
  });

  it('falls back to .claude when .agents is missing', async () => {
    writeLspConfig(claudeLspPath, { gopls: { command: 'gopls' } });

    const result = await discoverLspServers(testCwd);

    expect(
      result.servers.find(server => server.name === 'gopls')?.sourcePath
    ).toBe(claudeLspPath);
  });

  it('returns no failures or disabled entries when no config file exists', async () => {
    const result = await discoverLspServers(testCwd);

    expect(result.failures).toEqual([]);
    expect(result.disabled).toEqual([]);
    expect(result.servers.map(server => server.name)).toEqual(['typescript']);
  });

  it('collects a failure entry for invalid JSON', async () => {
    fakeFs.directories.add(path.dirname(projectLspPath));
    fakeFs.files.set(projectLspPath, 'not json');

    const result = await discoverLspServers(testCwd);

    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]).toMatchObject({
      name: projectLspPath,
      sourcePath: projectLspPath,
    });
  });

  it('collects a failure entry for a server entry failing validation', async () => {
    writeLspConfig(projectLspPath, {
      broken: { args: ['--stdio'] },
      healthy: { command: 'gopls' },
    });

    const result = await discoverLspServers(testCwd);

    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]).toMatchObject({
      name: 'broken',
      sourcePath: projectLspPath,
    });
    expect(result.servers.map(server => server.name)).toEqual([
      'healthy',
      'typescript',
    ]);
  });

  it('includes the built-in typescript server when unconfigured', async () => {
    writeLspConfig(projectLspPath, { gopls: { command: 'gopls' } });

    const result = await discoverLspServers(testCwd);

    expect(result.servers).toContainEqual({
      name: 'typescript',
      definition: {
        name: 'typescript',
        command: 'typescript-language-server',
        args: ['--stdio'],
        sourcePath: 'builtin',
      },
      sourcePath: 'builtin',
    });
  });

  it('lets a config entry override the built-in typescript server', async () => {
    writeLspConfig(projectLspPath, {
      typescript: { command: 'custom-tsserver', args: ['--stdio'] },
    });

    const result = await discoverLspServers(testCwd);
    const typescriptServers = result.servers.filter(
      server => server.name === 'typescript'
    );

    expect(typescriptServers).toHaveLength(1);
    expect(typescriptServers[0]?.definition).toMatchObject({
      command: 'custom-tsserver',
      sourcePath: projectLspPath,
    });
  });

  it('reports a disabled built-in and drops it from the servers', async () => {
    writeLspConfig(projectLspPath, {
      typescript: { command: 'typescript-language-server', disabled: true },
    });

    const result = await discoverLspServers(testCwd);

    expect(result.disabled).toEqual([
      { name: 'typescript', sourcePath: projectLspPath },
    ]);
    expect(result.servers).toEqual([]);
  });
});

describe('resolveCommandPath', () => {
  it('resolves a binary in the cwd node_modules/.bin', () => {
    const binPath = path.join(testCwd, 'node_modules', '.bin', 'tsserver');
    fakeFs.directories.add(path.join(testCwd, 'node_modules', '.bin'));
    fakeFs.files.set(binPath, '');

    expect(resolveCommandPath('tsserver', testCwd)).toBe(binPath);
  });

  it('walks up parent directories looking for node_modules/.bin', () => {
    const nestedCwd = path.join(testCwd, 'packages', 'app');
    const binPath = path.join(testCwd, 'node_modules', '.bin', 'tsserver');
    fakeFs.directories.add(binPath.slice(0, binPath.lastIndexOf('/')));
    fakeFs.files.set(binPath, '');

    expect(resolveCommandPath('tsserver', nestedCwd)).toBe(binPath);
  });

  it('falls back to directories on the PATH env var', () => {
    const originalPath = process.env.PATH;
    process.env.PATH = '/fake-tools';
    try {
      fakeFs.files.set('/fake-tools/gopls', '');

      expect(resolveCommandPath('gopls', testCwd)).toBe(
        path.join('/fake-tools', 'gopls')
      );
    } finally {
      process.env.PATH = originalPath;
    }
  });

  it('counts an absolute command that exists on disk', () => {
    fakeFs.files.set('/opt/bin/gopls', '');

    expect(resolveCommandPath('/opt/bin/gopls', testCwd)).toBe(
      '/opt/bin/gopls'
    );
  });

  it('returns undefined when the command cannot be resolved', () => {
    const originalPath = process.env.PATH;
    process.env.PATH = '/fake-tools';
    try {
      expect(resolveCommandPath('missing-server', testCwd)).toBeUndefined();
    } finally {
      process.env.PATH = originalPath;
    }
  });
});

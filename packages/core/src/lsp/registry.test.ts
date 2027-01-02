import { mockFilePath, TEST_CWD } from '@eccentric-agent/utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LspRegistry } from './registry';
import {
  LspLanguage,
  type LspServer,
  LspServerStatus,
  type StatefulLspServer,
} from './types';

const { discoverMock, availableMock, resolveMock, startMock } = vi.hoisted(
  () => ({
    discoverMock: vi.fn(),
    availableMock: vi.fn(),
    resolveMock: vi.fn(),
    startMock: vi.fn(),
  })
);

vi.mock('./discovery', () => ({
  discoverLspServers: discoverMock,
  isServerAvailable: availableMock,
  resolveCommandPath: resolveMock,
}));

vi.mock('./server', () => ({
  LanguageServer: { start: startMock },
}));

const signal = new AbortController().signal;

type StartCall = [
  name: string,
  definition: LspServer,
  cwd: string,
  signal: AbortSignal,
  onFailure: (err: Error) => void,
];

const sourcePath = mockFilePath(TEST_CWD, 'lsp');

function makeLspDefinition(name: string, command = name): LspServer {
  return { name, command, args: ['--stdio'], sourcePath };
}

function makeLspDiscoveryWithServers(...names: string[]) {
  return {
    servers: new Map(names.map(name => [name, makeLspDefinition(name)])),
    failures: [],
    disabled: [],
  };
}

function mockServer(updates: Partial<{ name: string }> = {}) {
  const { name = 'mock-server' } = updates;
  return {
    name,
    status: 'active',
    request: vi.fn(),
    close: vi.fn().mockResolvedValue(undefined),
  };
}

beforeEach(() => {
  discoverMock.mockReset().mockResolvedValue(makeLspDiscoveryWithServers());
  availableMock.mockReset().mockReturnValue(true);
  resolveMock
    .mockReset()
    .mockImplementation((command: string) => `/bin/${command}`);
  startMock
    .mockReset()
    .mockResolvedValue(okResult(mockServer({ name: 'typescript' })));
});

function okResult(server: unknown) {
  return { ok: true, data: server };
}

async function flushMicrotasks(): Promise<void> {
  for (let tick = 0; tick < 20; tick++) await Promise.resolve();
}

describe('LspRegistry', () => {
  it('reports unavailable servers as failed entries instead of hiding them', async () => {
    discoverMock.mockResolvedValue(
      makeLspDiscoveryWithServers('typescript', 'gopls', 'rust')
    );
    availableMock.mockImplementation(
      (definition: LspServer) => definition.command !== 'rust'
    );

    const registry = new LspRegistry();
    const entries = await registry.listServers(sourcePath);

    expect(entries.map(entry => entry.name)).toEqual([
      'typescript',
      'gopls',
      'rust',
    ]);
    expect(entries[2]).toMatchObject({
      name: 'rust',
      status: LspServerStatus.FAILED,
      failure: 'Command "rust" was not found',
      sourcePath,
    });
  });

  it('surfaces discovery failures as failed entries', async () => {
    discoverMock.mockResolvedValue({
      ...makeLspDiscoveryWithServers('typescript'),
      failures: [
        { name: 'broken', reason: 'invalid config', sourcePath: '/cfg' },
      ],
    });

    const registry = new LspRegistry();
    const entries = await registry.listServers(TEST_CWD);

    expect(entries).toContainEqual(
      expect.objectContaining<Partial<StatefulLspServer>>({
        name: 'broken',
        status: LspServerStatus.FAILED,
        failure: 'invalid config',
        sourcePath: '/cfg',
      })
    );
  });

  it('marks a running server failed when it crashes after activation', async () => {
    discoverMock.mockResolvedValue(makeLspDiscoveryWithServers('typescript'));
    let onFailure!: (err: Error) => void;
    // Spread avoids max-params: StartCall mirrors the LanguageServer.start signature.
    startMock.mockImplementation((...args: StartCall) => {
      onFailure = args[4];
      return Promise.resolve(okResult(mockServer({ name: args[0] })));
    });

    const onStateChange = vi.fn();
    const registry = new LspRegistry(onStateChange);
    await registry.activate('typescript', TEST_CWD, signal);
    expect(registry.isActive('typescript')).toBe(true);

    onFailure(new Error('crashed'));

    expect(registry.isActive('typescript')).toBe(false);
    expect(registry.isRunning('typescript')).toBe(false);
    expect(registry.activeServer('typescript').hasValue()).toBe(false);
    expect(await registry.listServers(sourcePath)).toEqual([
      expect.objectContaining<Partial<StatefulLspServer>>({
        name: 'typescript',
        status: LspServerStatus.FAILED,
        failure: 'crashed',
        sourcePath,
      }),
    ]);
    expect(onStateChange).toHaveBeenCalled();

    await registry.activate('typescript', sourcePath, signal);
    expect(startMock).toHaveBeenCalledTimes(2);
  });

  it('ignores failures reported while the registry is closing', async () => {
    discoverMock.mockResolvedValue(makeLspDiscoveryWithServers('typescript'));
    let onFailure!: (err: Error) => void;
    // Spread avoids max-params: StartCall mirrors the LanguageServer.start signature.
    startMock.mockImplementation((...args: StartCall) => {
      onFailure = args[4];
      return Promise.resolve(okResult(mockServer({ name: args[0] })));
    });

    const registry = new LspRegistry();
    await registry.activate('typescript', TEST_CWD, signal);

    await registry.close();
    onFailure(new Error('crashed during close'));

    expect(registry.isActive('typescript')).toBe(false);
    const entries = await registry.listServers(TEST_CWD);
    expect(
      entries.every(entry => entry.status !== LspServerStatus.FAILED)
    ).toBe(true);
  });

  it('reports the live status and failure for a failed activation', async () => {
    discoverMock.mockResolvedValue(makeLspDiscoveryWithServers('typescript'));
    startMock.mockRejectedValue(new Error('spawn failed'));

    const registry = new LspRegistry();
    await expect(
      registry.activate('typescript', sourcePath, signal)
    ).rejects.toThrow('spawn failed');

    const entries = await registry.listServers(sourcePath);
    expect(entries).toContainEqual(
      expect.objectContaining<Partial<StatefulLspServer>>({
        name: 'typescript',
        status: LspServerStatus.FAILED,
        failure: 'spawn failed',
        sourcePath,
      })
    );
  });

  it('transitions inactive → starting → active on resolve', async () => {
    discoverMock.mockResolvedValue(makeLspDiscoveryWithServers('typescript'));
    let resolveStart!: (value: unknown) => void;
    startMock.mockImplementation(
      () => new Promise(resolve => (resolveStart = resolve))
    );

    const registry = new LspRegistry();
    const activation = registry.activate('typescript', TEST_CWD, signal);

    // `entries` awaits, flushing the microtasks that lead to `LanguageServer.start`.
    expect((await registry.listServers(TEST_CWD))[0]?.status).toBe('starting');
    expect(startMock).toHaveBeenCalledWith(
      'typescript',
      { ...makeLspDefinition('typescript'), command: '/bin/typescript' },
      TEST_CWD,
      signal,
      expect.any(Function)
    );
    expect(registry.isActive('typescript')).toBe(false);
    expect(registry.isRunning('typescript')).toBe(false);

    resolveStart(okResult(mockServer({ name: 'typescript' })));
    await activation;

    expect(registry.isActive('typescript')).toBe(true);
    expect(registry.isRunning('typescript')).toBe(true);
    expect((await registry.listServers(TEST_CWD))[0]?.status).toBe('active');
  });

  it('is a no-op while already active', async () => {
    discoverMock.mockResolvedValue(makeLspDiscoveryWithServers('typescript'));
    startMock.mockResolvedValue(okResult(mockServer({ name: 'typescript' })));

    const registry = new LspRegistry();
    await registry.activate('typescript', TEST_CWD, signal);
    await registry.activate('typescript', TEST_CWD, signal);

    expect(startMock).toHaveBeenCalledTimes(1);
  });

  it('is a no-op while a start is in flight', async () => {
    discoverMock.mockResolvedValue(makeLspDiscoveryWithServers('typescript'));
    let resolveStart!: (value: unknown) => void;
    startMock.mockImplementation(
      () => new Promise(resolve => (resolveStart = resolve))
    );

    const registry = new LspRegistry();
    const first = registry.activate('typescript', TEST_CWD, signal);
    const second = registry.activate('typescript', TEST_CWD, signal);

    await flushMicrotasks();
    resolveStart(okResult(mockServer({ name: 'typescript' })));
    await Promise.all([first, second]);

    expect(startMock).toHaveBeenCalledTimes(1);
  });

  it('awaits the in-flight start when activation is requested again while starting', async () => {
    discoverMock.mockResolvedValue(makeLspDiscoveryWithServers('typescript'));
    let resolveStart!: (value: unknown) => void;
    startMock.mockImplementation(
      () => new Promise(resolve => (resolveStart = resolve))
    );

    const registry = new LspRegistry();
    const first = registry.activate('typescript', TEST_CWD, signal);
    const second = registry.activate('typescript', TEST_CWD, signal);

    let secondSettled = false;
    void second.then(
      () => {
        secondSettled = true;
      },
      () => {}
    );

    await flushMicrotasks();
    expect(secondSettled).toBe(false);

    resolveStart(okResult(mockServer({ name: 'typescript' })));
    await Promise.all([first, second]);

    expect(secondSettled).toBe(true);
    expect(startMock).toHaveBeenCalledTimes(1);
  });

  it('closes every activated server', async () => {
    discoverMock.mockResolvedValue(
      makeLspDiscoveryWithServers('typescript', 'gopls')
    );

    const registry = new LspRegistry();
    const typescript = mockServer({ name: 'typescript' });
    const gopls = mockServer({ name: 'gopls' });
    startMock
      .mockResolvedValueOnce(okResult(typescript))
      .mockResolvedValueOnce(okResult(gopls));

    await registry.activate('typescript', TEST_CWD, signal);
    await registry.activate('gopls', TEST_CWD, signal);
    await registry.close();

    expect(typescript.close).toHaveBeenCalledOnce();
    expect(gopls.close).toHaveBeenCalledOnce();
    expect(registry.isActive('typescript')).toBe(false);
    expect(registry.isRunning('typescript')).toBe(false);
  });

  describe('activateAll', () => {
    it('starts every available inactive server', async () => {
      discoverMock.mockResolvedValue(
        makeLspDiscoveryWithServers('typescript', 'gopls')
      );
      startMock.mockImplementation((name: string) =>
        Promise.resolve(okResult(mockServer({ name })))
      );

      const registry = new LspRegistry();
      await registry.activateAll(TEST_CWD, signal);

      expect(startMock).toHaveBeenCalledTimes(2);
      expect(registry.isActive('typescript')).toBe(true);
      expect(registry.isActive('gopls')).toBe(true);
    });

    it('is a no-op for servers that are already active', async () => {
      discoverMock.mockResolvedValue(
        makeLspDiscoveryWithServers('typescript', 'gopls')
      );
      startMock.mockImplementation((name: string) =>
        Promise.resolve(okResult(mockServer({ name })))
      );

      const registry = new LspRegistry();
      await registry.activateAll(TEST_CWD, signal);
      await registry.activateAll(TEST_CWD, signal);

      expect(startMock).toHaveBeenCalledTimes(2);
    });

    it('resolves even when a server fails to start', async () => {
      discoverMock.mockResolvedValue(
        makeLspDiscoveryWithServers('typescript', 'gopls')
      );
      startMock.mockRejectedValue(new Error('spawn failed'));

      const registry = new LspRegistry();

      await expect(
        registry.activateAll(TEST_CWD, signal)
      ).resolves.toBeUndefined();
      expect(registry.isActive('typescript')).toBe(false);
    });
  });

  describe('resolveServerForLanguage', () => {
    it('returns the discovered server whose command serves the language', async () => {
      discoverMock.mockResolvedValue(
        makeLspDiscoveryWithServers('gopls', 'tsserver')
      );

      const registry = new LspRegistry();
      const serverName = await registry.resolveServerForLanguage(
        LspLanguage.GO,
        sourcePath
      );

      expect.assert(serverName.hasValue(), 'No LSP found');
      expect(serverName.value()).toBe('gopls');
    });

    it('prefers an already-active candidate over an inactive one', async () => {
      discoverMock.mockResolvedValue(
        makeLspDiscoveryWithServers('tsserver', 'vtsls')
      );
      startMock.mockImplementation((name: string) =>
        Promise.resolve(okResult(mockServer({ name })))
      );

      const registry = new LspRegistry();
      await registry.activate('vtsls', TEST_CWD, signal);

      const serverName = await registry.resolveServerForLanguage(
        LspLanguage.TYPESCRIPT,
        TEST_CWD
      );

      expect.assert(serverName.hasValue());
      expect(serverName.value()).toBe('vtsls');
    });

    it('skips candidates whose command is not available and picks the next one', async () => {
      discoverMock.mockResolvedValue(
        makeLspDiscoveryWithServers('tsserver', 'vtsls')
      );
      availableMock.mockImplementation(
        (definition: LspServer) => definition.command !== 'tsserver'
      );

      const registry = new LspRegistry();
      const serverName = await registry.resolveServerForLanguage(
        LspLanguage.TYPESCRIPT,
        TEST_CWD
      );

      expect.assert(serverName.hasValue());
      expect(serverName.value()).toBe('vtsls');
    });

    it('resolves to an empty Optional when no server serves the language', async () => {
      discoverMock.mockResolvedValue(makeLspDiscoveryWithServers('gopls'));

      const registry = new LspRegistry();
      const serverName = await registry.resolveServerForLanguage(
        LspLanguage.PYTHON,
        TEST_CWD
      );

      expect(serverName.hasValue()).toBe(false);
    });
  });

  describe('activeServer', () => {
    it('returns the live server when registered and active', async () => {
      discoverMock.mockResolvedValue(makeLspDiscoveryWithServers('typescript'));

      const registry = new LspRegistry();
      await registry.activate('typescript', TEST_CWD, signal);

      const server = registry.activeServer('typescript');
      expect.assert(server.hasValue());
      expect(server.value().name).toBe('typescript');
    });

    it('returns empty when no live server is registered', () => {
      const registry = new LspRegistry();

      expect(registry.activeServer('typescript').hasValue()).toBe(false);
    });

    it('returns empty when the live server is not active', async () => {
      discoverMock.mockResolvedValue(makeLspDiscoveryWithServers('typescript'));
      startMock.mockResolvedValue(
        okResult({
          name: 'typescript',
          status: 'failed',
          request: vi.fn(),
          close: vi.fn().mockResolvedValue(undefined),
        })
      );

      const registry = new LspRegistry();
      await registry.activate('typescript', TEST_CWD, signal);

      expect(registry.activeServer('typescript').hasValue()).toBe(false);
    });
  });
});

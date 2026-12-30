import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LspRegistry } from './registry';
import {
  LspLanguage,
  type LspServerDefinition,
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

const testCwd = '/project';
const signal = new AbortController().signal;

type StartCall = [
  name: string,
  definition: LspServerDefinition,
  cwd: string,
  signal: AbortSignal,
  onFailure: (err: Error) => void,
];

function definition(name: string, command = name): LspServerDefinition {
  return { name, command, args: ['--stdio'], sourcePath: '/config' };
}

function discovered(...names: string[]) {
  return {
    servers: names.map(name => definition(name)),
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
  discoverMock.mockReset().mockResolvedValue(discovered());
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
    discoverMock.mockResolvedValue(discovered('typescript', 'gopls', 'rust'));
    availableMock.mockImplementation(
      (definition: LspServerDefinition) => definition.command !== 'rust'
    );

    const registry = new LspRegistry();
    const entries = await registry.listServers(testCwd);

    expect(entries.map(entry => entry.name)).toEqual([
      'typescript',
      'gopls',
      'rust',
    ]);
    expect(entries[2]).toMatchObject({
      name: 'rust',
      status: LspServerStatus.FAILED,
      failure: 'Command "rust" was not found',
      sourcePath: '/config',
    });
  });

  it('surfaces discovery failures as failed entries', async () => {
    discoverMock.mockResolvedValue({
      ...discovered('typescript'),
      failures: [
        { name: 'broken', reason: 'invalid config', sourcePath: '/cfg' },
      ],
    });

    const registry = new LspRegistry();
    const entries = await registry.listServers(testCwd);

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
    discoverMock.mockResolvedValue(discovered('typescript'));
    let onFailure!: (err: Error) => void;
    // Spread avoids max-params: StartCall mirrors the LanguageServer.start signature.
    startMock.mockImplementation((...args: StartCall) => {
      onFailure = args[4];
      return Promise.resolve(okResult(mockServer({ name: args[0] })));
    });

    const onStateChange = vi.fn();
    const registry = new LspRegistry(onStateChange);
    await registry.activate('typescript', testCwd, signal);
    expect(registry.isActive('typescript')).toBe(true);

    onFailure(new Error('crashed'));

    expect(registry.isActive('typescript')).toBe(false);
    expect(registry.isRunning('typescript')).toBe(false);
    expect(registry.activeServer('typescript').hasValue()).toBe(false);
    expect(await registry.listServers(testCwd)).toEqual([
      expect.objectContaining<Partial<StatefulLspServer>>({
        name: 'typescript',
        status: LspServerStatus.FAILED,
        failure: 'crashed',
        sourcePath: '/config',
      }),
    ]);
    expect(onStateChange).toHaveBeenCalled();

    await registry.activate('typescript', testCwd, signal);
    expect(startMock).toHaveBeenCalledTimes(2);
  });

  it('ignores failures reported while the registry is closing', async () => {
    discoverMock.mockResolvedValue(discovered('typescript'));
    let onFailure!: (err: Error) => void;
    // Spread avoids max-params: StartCall mirrors the LanguageServer.start signature.
    startMock.mockImplementation((...args: StartCall) => {
      onFailure = args[4];
      return Promise.resolve(okResult(mockServer({ name: args[0] })));
    });

    const registry = new LspRegistry();
    await registry.activate('typescript', testCwd, signal);

    await registry.close();
    onFailure(new Error('crashed during close'));

    expect(registry.isActive('typescript')).toBe(false);
    const entries = await registry.listServers(testCwd);
    expect(
      entries.every(entry => entry.status !== LspServerStatus.FAILED)
    ).toBe(true);
  });

  it('reports the live status and failure for a failed activation', async () => {
    discoverMock.mockResolvedValue(discovered('typescript'));
    startMock.mockRejectedValue(new Error('spawn failed'));

    const registry = new LspRegistry();
    await expect(
      registry.activate('typescript', testCwd, signal)
    ).rejects.toThrow('spawn failed');

    const entries = await registry.listServers(testCwd);
    expect(entries).toContainEqual(
      expect.objectContaining<Partial<StatefulLspServer>>({
        name: 'typescript',
        status: LspServerStatus.FAILED,
        failure: 'spawn failed',
        sourcePath: '/config',
      })
    );
  });

  it('transitions inactive → starting → active on resolve', async () => {
    discoverMock.mockResolvedValue(discovered('typescript'));
    let resolveStart!: (value: unknown) => void;
    startMock.mockImplementation(
      () => new Promise(resolve => (resolveStart = resolve))
    );

    const registry = new LspRegistry();
    const activation = registry.activate('typescript', testCwd, signal);

    // `entries` awaits, flushing the microtasks that lead to `LanguageServer.start`.
    expect((await registry.listServers(testCwd))[0]?.status).toBe('starting');
    expect(startMock).toHaveBeenCalledWith(
      'typescript',
      { ...definition('typescript'), command: '/bin/typescript' },
      testCwd,
      signal,
      expect.any(Function)
    );
    expect(registry.isActive('typescript')).toBe(false);
    expect(registry.isRunning('typescript')).toBe(false);

    resolveStart(okResult(mockServer({ name: 'typescript' })));
    await activation;

    expect(registry.isActive('typescript')).toBe(true);
    expect(registry.isRunning('typescript')).toBe(true);
    expect((await registry.listServers(testCwd))[0]?.status).toBe('active');
  });

  it('is a no-op while already active', async () => {
    discoverMock.mockResolvedValue(discovered('typescript'));
    startMock.mockResolvedValue(okResult(mockServer({ name: 'typescript' })));

    const registry = new LspRegistry();
    await registry.activate('typescript', testCwd, signal);
    await registry.activate('typescript', testCwd, signal);

    expect(startMock).toHaveBeenCalledTimes(1);
  });

  it('is a no-op while a start is in flight', async () => {
    discoverMock.mockResolvedValue(discovered('typescript'));
    let resolveStart!: (value: unknown) => void;
    startMock.mockImplementation(
      () => new Promise(resolve => (resolveStart = resolve))
    );

    const registry = new LspRegistry();
    const first = registry.activate('typescript', testCwd, signal);
    const second = registry.activate('typescript', testCwd, signal);

    await flushMicrotasks();
    resolveStart(okResult(mockServer({ name: 'typescript' })));
    await Promise.all([first, second]);

    expect(startMock).toHaveBeenCalledTimes(1);
  });

  it('awaits the in-flight start when activation is requested again while starting', async () => {
    discoverMock.mockResolvedValue(discovered('typescript'));
    let resolveStart!: (value: unknown) => void;
    startMock.mockImplementation(
      () => new Promise(resolve => (resolveStart = resolve))
    );

    const registry = new LspRegistry();
    const first = registry.activate('typescript', testCwd, signal);
    const second = registry.activate('typescript', testCwd, signal);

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
    discoverMock.mockResolvedValue(discovered('typescript', 'gopls'));

    const registry = new LspRegistry();
    const typescript = mockServer({ name: 'typescript' });
    const gopls = mockServer({ name: 'gopls' });
    startMock
      .mockResolvedValueOnce(okResult(typescript))
      .mockResolvedValueOnce(okResult(gopls));

    await registry.activate('typescript', testCwd, signal);
    await registry.activate('gopls', testCwd, signal);
    await registry.close();

    expect(typescript.close).toHaveBeenCalledOnce();
    expect(gopls.close).toHaveBeenCalledOnce();
    expect(registry.isActive('typescript')).toBe(false);
    expect(registry.isRunning('typescript')).toBe(false);
  });

  describe('activateAll', () => {
    it('starts every available inactive server', async () => {
      discoverMock.mockResolvedValue(discovered('typescript', 'gopls'));
      startMock.mockImplementation((name: string) =>
        Promise.resolve(okResult(mockServer({ name })))
      );

      const registry = new LspRegistry();
      await registry.activateAll(testCwd, signal);

      expect(startMock).toHaveBeenCalledTimes(2);
      expect(registry.isActive('typescript')).toBe(true);
      expect(registry.isActive('gopls')).toBe(true);
    });

    it('is a no-op for servers that are already active', async () => {
      discoverMock.mockResolvedValue(discovered('typescript', 'gopls'));
      startMock.mockImplementation((name: string) =>
        Promise.resolve(okResult(mockServer({ name })))
      );

      const registry = new LspRegistry();
      await registry.activateAll(testCwd, signal);
      await registry.activateAll(testCwd, signal);

      expect(startMock).toHaveBeenCalledTimes(2);
    });

    it('resolves even when a server fails to start', async () => {
      discoverMock.mockResolvedValue(discovered('typescript', 'gopls'));
      startMock.mockRejectedValue(new Error('spawn failed'));

      const registry = new LspRegistry();

      await expect(
        registry.activateAll(testCwd, signal)
      ).resolves.toBeUndefined();
      expect(registry.isActive('typescript')).toBe(false);
    });
  });

  describe('resolveServerForLanguage', () => {
    it('returns the discovered server whose command serves the language', async () => {
      discoverMock.mockResolvedValue(discovered('gopls', 'tsserver'));

      const registry = new LspRegistry();
      const serverName = await registry.resolveServerForLanguage(
        LspLanguage.GO,
        testCwd
      );

      expect.assert(serverName.hasValue());
      expect(serverName.value()).toBe('gopls');
    });

    it('prefers an already-active candidate over an inactive one', async () => {
      discoverMock.mockResolvedValue(discovered('tsserver', 'vtsls'));
      startMock.mockImplementation((name: string) =>
        Promise.resolve(okResult(mockServer({ name })))
      );

      const registry = new LspRegistry();
      await registry.activate('vtsls', testCwd, signal);

      const serverName = await registry.resolveServerForLanguage(
        LspLanguage.TYPESCRIPT,
        testCwd
      );

      expect.assert(serverName.hasValue());
      expect(serverName.value()).toBe('vtsls');
    });

    it('skips candidates whose command is not available and picks the next one', async () => {
      discoverMock.mockResolvedValue(discovered('tsserver', 'vtsls'));
      availableMock.mockImplementation(
        (definition: LspServerDefinition) => definition.command !== 'tsserver'
      );

      const registry = new LspRegistry();
      const serverName = await registry.resolveServerForLanguage(
        LspLanguage.TYPESCRIPT,
        testCwd
      );

      expect.assert(serverName.hasValue());
      expect(serverName.value()).toBe('vtsls');
    });

    it('resolves to an empty Optional when no server serves the language', async () => {
      discoverMock.mockResolvedValue(discovered('gopls'));

      const registry = new LspRegistry();
      const serverName = await registry.resolveServerForLanguage(
        LspLanguage.PYTHON,
        testCwd
      );

      expect(serverName.hasValue()).toBe(false);
    });
  });

  describe('activeServer', () => {
    it('returns the live server when registered and active', async () => {
      discoverMock.mockResolvedValue(discovered('typescript'));

      const registry = new LspRegistry();
      await registry.activate('typescript', testCwd, signal);

      const server = registry.activeServer('typescript');
      expect.assert(server.hasValue());
      expect(server.value().name).toBe('typescript');
    });

    it('returns empty when no live server is registered', () => {
      const registry = new LspRegistry();

      expect(registry.activeServer('typescript').hasValue()).toBe(false);
    });

    it('returns empty when the live server is not active', async () => {
      discoverMock.mockResolvedValue(discovered('typescript'));
      startMock.mockResolvedValue(
        okResult({
          name: 'typescript',
          status: 'failed',
          request: vi.fn(),
          close: vi.fn().mockResolvedValue(undefined),
        })
      );

      const registry = new LspRegistry();
      await registry.activate('typescript', testCwd, signal);

      expect(registry.activeServer('typescript').hasValue()).toBe(false);
    });
  });
});

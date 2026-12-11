import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LspServerDefinition } from './types';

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
  failureReason: (err: unknown) =>
    err instanceof Error ? err.message : String(err),
}));

vi.mock('./server', () => ({
  LanguageServer: { start: startMock },
}));

import { LspRegistry } from './registry';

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
    servers: names.map(name => ({
      name,
      definition: definition(name),
      sourcePath: '/config',
    })),
    failures: [],
    disabled: [],
  };
}

function fakeServer(name: string) {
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
  startMock.mockReset().mockResolvedValue(okResult(fakeServer('typescript')));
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
    const entries = await registry.entries(testCwd);

    expect(entries.map(entry => entry.name)).toEqual([
      'typescript',
      'gopls',
      'rust',
    ]);
    expect(entries[2]).toEqual({
      name: 'rust',
      status: 'failed',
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
    const entries = await registry.entries(testCwd);

    expect(entries).toContainEqual({
      name: 'broken',
      status: 'failed',
      failure: 'invalid config',
      sourcePath: '/cfg',
    });
  });

  it('marks a running server failed when it crashes after activation', async () => {
    discoverMock.mockResolvedValue(discovered('typescript'));
    let onFailure!: (err: Error) => void;
    // Spread avoids max-params: StartCall mirrors the LanguageServer.start signature.
    startMock.mockImplementation((...args: StartCall) => {
      onFailure = args[4];
      return Promise.resolve(okResult(fakeServer(args[0])));
    });

    const onStateChange = vi.fn();
    const registry = new LspRegistry(onStateChange);
    await registry.activate('typescript', testCwd, signal);
    expect(registry.isActive('typescript')).toBe(true);

    onFailure(new Error('crashed'));

    expect(registry.isActive('typescript')).toBe(false);
    expect(registry.isRunning('typescript')).toBe(false);
    expect(registry.activeServer('typescript').hasValue()).toBe(false);
    expect(await registry.entries(testCwd)).toEqual([
      {
        name: 'typescript',
        status: 'failed',
        failure: 'crashed',
        sourcePath: '/config',
      },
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
      return Promise.resolve(okResult(fakeServer(args[0])));
    });

    const registry = new LspRegistry();
    await registry.activate('typescript', testCwd, signal);

    await registry.close();
    onFailure(new Error('crashed during close'));

    expect(registry.isActive('typescript')).toBe(false);
    const entries = await registry.entries(testCwd);
    expect(entries.every(entry => entry.status !== 'failed')).toBe(true);
  });

  it('reports the live status and failure for a failed activation', async () => {
    discoverMock.mockResolvedValue(discovered('typescript'));
    startMock.mockRejectedValue(new Error('spawn failed'));

    const registry = new LspRegistry();
    await expect(
      registry.activate('typescript', testCwd, signal)
    ).rejects.toThrow('spawn failed');

    const entries = await registry.entries(testCwd);
    expect(entries).toEqual([
      {
        name: 'typescript',
        status: 'failed',
        failure: 'spawn failed',
        sourcePath: '/config',
      },
    ]);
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
    expect((await registry.entries(testCwd))[0]?.status).toBe('starting');
    expect(startMock).toHaveBeenCalledWith(
      'typescript',
      { ...definition('typescript'), command: '/bin/typescript' },
      testCwd,
      signal,
      expect.any(Function)
    );
    expect(registry.isActive('typescript')).toBe(false);
    expect(registry.isRunning('typescript')).toBe(false);

    resolveStart(okResult(fakeServer('typescript')));
    await activation;

    expect(registry.isActive('typescript')).toBe(true);
    expect(registry.isRunning('typescript')).toBe(true);
    expect((await registry.entries(testCwd))[0]?.status).toBe('active');
  });

  it('is a no-op while already active', async () => {
    discoverMock.mockResolvedValue(discovered('typescript'));
    startMock.mockResolvedValue(okResult(fakeServer('typescript')));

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
    resolveStart(okResult(fakeServer('typescript')));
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

    resolveStart(okResult(fakeServer('typescript')));
    await Promise.all([first, second]);

    expect(secondSettled).toBe(true);
    expect(startMock).toHaveBeenCalledTimes(1);
  });

  it('closes every activated server', async () => {
    discoverMock.mockResolvedValue(discovered('typescript', 'gopls'));

    const registry = new LspRegistry();
    const typescript = fakeServer('typescript');
    const gopls = fakeServer('gopls');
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

  it('resolves when closing with no activated servers', async () => {
    const registry = new LspRegistry();

    await expect(registry.close()).resolves.toBeUndefined();
  });

  describe('activateAll', () => {
    it('starts every available inactive server', async () => {
      discoverMock.mockResolvedValue(discovered('typescript', 'gopls'));
      startMock.mockImplementation((name: string) =>
        Promise.resolve(okResult(fakeServer(name)))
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
        Promise.resolve(okResult(fakeServer(name)))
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

  describe('activeServer', () => {
    it('returns the live server when registered and active', async () => {
      discoverMock.mockResolvedValue(discovered('typescript'));

      const registry = new LspRegistry();
      await registry.activate('typescript', testCwd, signal);

      const server = registry.activeServer('typescript');
      expect(server.hasValue()).toBe(true);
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

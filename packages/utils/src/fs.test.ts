import { readFile, writeFile } from 'fs/promises';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeFs, resetFakeFs } from './__testutils__/fake-fs';
import { abbreviatePath, FileMutex, getProjectRoot } from './fs';

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const { fakeNodeFsPromisesModule } = await import('./__testutils__/fake-fs');
  return fakeNodeFsPromisesModule(actual);
});

vi.mock('fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('fs/promises')>();
  const { fakeNodeFsPromisesModule } = await import('./__testutils__/fake-fs');
  return fakeNodeFsPromisesModule(actual);
});

const filePath = '/fs-gate/notes.txt';
const otherPath = '/fs-gate/other.txt';

interface Deferred {
  promise: Promise<void>;
  resolve: () => void;
}

function deferred(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>(resolvePromise => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

async function appendViaGate(
  gate: FileMutex,
  path: string,
  label: string,
  hold?: Promise<void>
): Promise<void> {
  return gate.lockFiles([path], async () => {
    const canonical = resolve(path);
    const current = await readFile(canonical, 'utf8');
    if (hold !== undefined) await hold;
    await writeFile(canonical, `${current}${label}\n`);
  });
}

beforeEach(() => {
  resetFakeFs();
  fakeFs.files.set(filePath, '');
});

describe('FileGate', () => {
  it('serializes concurrent read-modify-writes on the same file', async () => {
    const gate = new FileMutex();
    const hold = deferred();

    const first = appendViaGate(gate, filePath, 'first', hold.promise);
    const second = appendViaGate(gate, filePath, 'second');
    hold.resolve();
    await Promise.all([first, second]);

    expect(await fakeFs.readFile(filePath)).toBe('first\nsecond\n');
  });

  it('releases the lock when the guarded operation fails', async () => {
    const gate = new FileMutex();
    const failing = gate.lockFiles([filePath], async () => {
      await Promise.resolve();
      throw new Error('boom');
    });
    const following = appendViaGate(gate, filePath, 'after');

    await expect(failing).rejects.toThrow('boom');
    await following;

    expect(await fakeFs.readFile(filePath)).toBe('after\n');
  });

  it('lets operations on different files run concurrently', async () => {
    fakeFs.files.set(otherPath, '');
    const gate = new FileMutex();
    const hold = deferred();

    const blocked = gate.lockFiles([filePath], async () => {
      await hold.promise;
    });
    const independent = appendViaGate(gate, otherPath, 'independent');

    await independent;
    expect(await fakeFs.readFile(otherPath)).toBe('independent\n');
    hold.resolve();
    await blocked;
  });

  it('treats different path spellings of the same file as one lock', async () => {
    const gate = new FileMutex();
    const hold = deferred();

    const absolute = appendViaGate(gate, filePath, 'absolute', hold.promise);
    const dotted = appendViaGate(gate, '/fs-gate/./notes.txt', 'dotted');
    hold.resolve();
    await Promise.all([absolute, dotted]);

    expect(await fakeFs.readFile(filePath)).toBe('absolute\ndotted\n');
  });

  it('completes when the same file is listed twice in one call', async () => {
    const gate = new FileMutex();

    await expect(
      gate.lockFiles([filePath, filePath], () => Promise.resolve('ok'))
    ).resolves.toBe('ok');
  });
});

describe('abbreviatePath', () => {
  const home = homedir();
  const project = '/work/app';

  it('replaces the project root with <project>', () => {
    expect(abbreviatePath('/work/app/.agents/mcp.json', project)).toBe(
      '<project>/.agents/mcp.json'
    );
  });

  it('replaces the home directory with ~', () => {
    expect(abbreviatePath(`${home}/.agents/mcp.json`, project)).toBe(
      '~/.agents/mcp.json'
    );
  });

  it('prefers <project> when the path is inside both home and project', () => {
    expect(
      abbreviatePath(
        `${home}/Projects/app/.agents/mcp.json`,
        `${home}/Projects/app`
      )
    ).toBe('<project>/.agents/mcp.json');
  });

  it('leaves paths outside home and project untouched', () => {
    expect(abbreviatePath('/opt/tools/mcp.json', project)).toBe(
      '/opt/tools/mcp.json'
    );
  });

  it('does not match bases that only share leading characters', () => {
    expect(abbreviatePath('/work/app2/mcp.json', project)).toBe(
      '/work/app2/mcp.json'
    );
  });

  it('replaces a path that is exactly the project root', () => {
    expect(abbreviatePath(project, project)).toBe('<project>');
  });
});

describe('getProjectRoot', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('prefers ECA_CWD over the process working directory', () => {
    vi.stubEnv('ECA_CWD', '/work/app');
    expect(getProjectRoot()).toBe('/work/app');
  });

  it('falls back to CWD when ECA_CWD is unset', () => {
    vi.stubEnv('ECA_CWD', undefined);
    vi.stubEnv('CWD', '/work/fallback');
    expect(getProjectRoot()).toBe('/work/fallback');
  });
});

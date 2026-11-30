import { readFile, writeFile } from 'fs/promises';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeFs, resetFakeFs } from '@__testutils__/fake-fs';
import { FileMutex } from './fs';

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const { fakeNodeFsPromisesModule } = await import('@__testutils__/fake-fs');
  return fakeNodeFsPromisesModule(actual);
});

vi.mock('fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('fs/promises')>();
  const { fakeNodeFsPromisesModule } = await import('@__testutils__/fake-fs');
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

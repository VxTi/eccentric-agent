import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeFs, resetFakeFs } from '@__testutils__/fake-fs';

vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const { fakeNodeFsModule } = await import('@__testutils__/fake-fs');
  return fakeNodeFsModule(actual);
});

import { loadEnv, requiredEnv } from './env';

const rootDirPath = '/project';

function seed(fileName: string, content: string): void {
  fakeFs.files.set(path.join(rootDirPath, fileName), content);
}

beforeEach(() => {
  resetFakeFs();
  fakeFs.directories.add(rootDirPath);
  // loadEnv writes directly into process.env; unstubAllEnvs only reverts
  // stubbed keys, so drop the test keys to keep tests independent
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('TEST_')) delete process.env[key];
  }
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('loadEnv', () => {
  it('does nothing when no env file exists', () => {
    expect(() => loadEnv(rootDirPath)).not.toThrow();
  });

  it('loads .env values into process.env', () => {
    seed('.env', 'TEST_API_KEY=abc');

    loadEnv(rootDirPath);

    expect(process.env.TEST_API_KEY).toBe('abc');
  });

  it('reads only the highest-priority matching file', () => {
    seed('.env', 'TEST_A=1');
    seed('.env.json', '{"TEST_B": "2"}');
    seed('.secrets.json', '{"TEST_C": "3"}');

    loadEnv(rootDirPath);

    expect(process.env.TEST_A).toBe('1');
    expect(process.env.TEST_B).toBeUndefined();
    expect(process.env.TEST_C).toBeUndefined();
  });

  it('falls through to the next candidate when the first does not exist', () => {
    seed('.env.json', '{"TEST_B": "2"}');

    loadEnv(rootDirPath);

    expect(process.env.TEST_B).toBe('2');
  });

  it('picks regex-matched files deterministically by sorted name', () => {
    seed('.env.beta', 'TEST_A=beta');
    seed('.env.alpha', 'TEST_A=alpha');

    loadEnv(rootDirPath);

    expect(process.env.TEST_A).toBe('alpha');
  });

  it('keeps values already present in process.env', () => {
    vi.stubEnv('TEST_A', 'existing');
    seed('.env', 'TEST_A=from-file');

    loadEnv(rootDirPath);

    expect(process.env.TEST_A).toBe('existing');
  });
});

describe('requiredEnv', () => {
  it('returns the value when the key is set', () => {
    vi.stubEnv('TEST_A', 'value');

    expect(requiredEnv('TEST_A')).toBe('value');
  });

  it('throws when the key is not set', () => {
    expect(() => requiredEnv('TEST_MISSING')).toThrow(
      "Env key 'TEST_MISSING' does not exist"
    );
  });
});

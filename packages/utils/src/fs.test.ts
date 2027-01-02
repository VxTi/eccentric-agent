import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  mockFilePath,
  mockFs,
  resetMockFs,
  TEST_CWD,
  TEST_HOME_CWD,
} from './__testutils__/mock-fs';
import { abbreviatePath, FileMutex, type FilePath, getProjectRoot } from './fs';

const filePath = mockFilePath(TEST_CWD, '/fs-gate/notes.txt');
const otherPath = mockFilePath(TEST_CWD, '/fs-gate/other.txt');

const { homedirMock } = vi.hoisted(() => ({
  homedirMock: vi.fn().mockImplementation(() => TEST_HOME_CWD),
}));

vi.mock('node:os', async importOriginal => {
  const original = await importOriginal<typeof import('node:os')>();
  return {
    ...original,
    homedir: homedirMock,
    default: {
      homedir: homedirMock,
    },
  };
});

async function appendViaGate(
  gate: FileMutex,
  path: FilePath,
  label: string,
  hold?: Promise<void>
): Promise<void> {
  return gate.lockFiles([path], async () => {
    const canonical = resolve(path);
    const current = await mockFs.readFile(canonical);
    if (hold !== undefined) await hold;
    await mockFs.writeFile(canonical, `${current}${label}\n`);
  });
}

beforeEach(() => {
  resetMockFs(({ files }) => {
    files.set(filePath, '');
  });
});

describe('FileGate', () => {
  it('serializes concurrent read-modify-writes on the same file', async () => {
    const gate = new FileMutex();
    const hold = Promise.withResolvers<void>();

    const first = appendViaGate(gate, filePath, 'first', hold.promise);
    const second = appendViaGate(gate, filePath, 'second');
    hold.resolve();
    await Promise.all([first, second]);

    expect(await mockFs.readFile(filePath)).toBe('first\nsecond\n');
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

    expect(await mockFs.readFile(filePath)).toBe('after\n');
  });

  it('lets operations on different files run concurrently', async () => {
    mockFs.files.set(otherPath, '');
    const gate = new FileMutex();
    const hold = Promise.withResolvers<void>();

    const blocked = gate.lockFiles([filePath], async () => {
      await hold.promise;
    });
    const independent = appendViaGate(gate, otherPath, 'independent');

    await independent;
    expect(await mockFs.readFile(otherPath)).toBe('independent\n');
    hold.resolve();
    await blocked;
  });

  it('treats different path spellings of the same file as one lock', async () => {
    const gate = new FileMutex();
    const hold = Promise.withResolvers<void>();

    const absolute = appendViaGate(gate, filePath, 'absolute', hold.promise);
    const dotted = appendViaGate(
      gate,
      mockFilePath(TEST_CWD, '/fs-gate/./notes.txt'),
      'dotted'
    );
    hold.resolve();
    await Promise.all([absolute, dotted]);

    expect(await mockFs.readFile(filePath)).toBe('absolute\ndotted\n');
  });

  it('completes when the same file is listed twice in one call', async () => {
    const gate = new FileMutex();

    await expect(
      gate.lockFiles([filePath, filePath], () => Promise.resolve('ok'))
    ).resolves.toBe('ok');
  });
});

describe('abbreviatePath', () => {
  it('replaces the project root with <project>', () => {
    expect(
      abbreviatePath(`${TEST_CWD}/.agents/mcp.json` as FilePath, TEST_CWD)
    ).toBe('<project>/.agents/mcp.json');
  });

  it('replaces the home directory with ~', () => {
    const homeDir = '/Users/test';
    const projectDir = `${homeDir}/project`;
    homedirMock.mockImplementationOnce(() => homeDir);
    expect(
      abbreviatePath(
        mockFilePath(`${homeDir}/.agents/mcp.json`),
        mockFilePath(projectDir)
      )
    ).toBe('~/.agents/mcp.json');
  });

  it('prefers <project> when the path is inside both home and project', () => {
    homedirMock.mockReturnValueOnce(TEST_HOME_CWD);
    expect(
      abbreviatePath(
        mockFilePath(`${TEST_HOME_CWD}/Projects/app/.agents/mcp.json`),
        mockFilePath(`${TEST_HOME_CWD}/Projects/app`)
      )
    ).toBe('<project>/.agents/mcp.json');
  });

  it('leaves paths outside home and project untouched', () => {
    expect(
      abbreviatePath(
        mockFilePath('/opt/tools/mcp.json'),
        mockFilePath('/some/unrelated/path')
      )
    ).toBe('/opt/tools/mcp.json');
  });

  it('does not match bases that only share leading characters', () => {
    expect(
      abbreviatePath(
        mockFilePath('/work/app2/mcp.json'),
        mockFilePath('/some/unrelated/path/mcp.json')
      )
    ).toBe('/work/app2/mcp.json');
  });

  it('replaces a path that is exactly the project root', () => {
    expect(abbreviatePath(TEST_CWD, TEST_CWD)).toBe('<project>');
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

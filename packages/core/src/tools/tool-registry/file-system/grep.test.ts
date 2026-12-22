import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { NotifierChannel } from '../../../events/notifier';
import { type ToolChannelParams } from '../../tool-definition';
import { grep } from './grep';
import {
  fakeFs,
  resetFakeFs,
} from '@eccentric-agent/utils/__testutils__/fake-fs';

vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const { fakeFs, fakeNodeFsModule, fakeNodeFsPromisesModule } =
    await import('@eccentric-agent/utils/__testutils__/fake-fs');
  // `grep.ts` imports the namespace (`import * as fs from 'node:fs'`), so its
  // `fs.promises.*` calls resolve through the named `promises` export — which
  // `fakeNodeFsModule` leaves real (it only fakes `default.promises.glob`).
  // Fake the promise surface on both paths: `glob` for the file walk, `stat`
  // and `readFile` for the per-file scan.
  const promises = {
    ...fakeNodeFsPromisesModule(actual.promises),
    glob: fakeFs.glob,
  };
  const fake = fakeNodeFsModule(actual) as Record<string, unknown> & {
    default: Record<string, unknown>;
  };
  return {
    ...fake,
    promises,
    default: { ...fake.default, promises },
  };
});

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const { fakeNodeFsPromisesModule } =
    await import('@eccentric-agent/utils/__testutils__/fake-fs');
  return fakeNodeFsPromisesModule(actual);
});

vi.mock('fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('fs/promises')>();
  const { fakeNodeFsPromisesModule } =
    await import('@eccentric-agent/utils/__testutils__/fake-fs');
  return fakeNodeFsPromisesModule(actual);
});

const channel = new NotifierChannel<ToolChannelParams>(
  'test',
  { sessionId: 'test-session' },
  () => {}
);
const signal = new AbortController().signal;

const fixtureDir = '/grep-test';

interface GlobOptions {
  cwd?: string;
  exclude?: (entryPath: string) => boolean;
}

/**
 * Minimal stand-in for `fs.promises.glob`: walks the fake tree under `cwd`,
 * yields paths relative to `cwd` matching the pattern, and honours `exclude`
 * on every ancestor directory first (like the real walker pruning a directory)
 * and then on the entry itself.
 */
function globFixture(pattern: string, options?: GlobOptions): Iterable<string> {
  const cwd = options?.cwd ?? process.cwd();
  const prefix = cwd.endsWith('/') ? cwd : `${cwd}/`;
  return [...fakeFs.files.keys()]
    .filter(filePath => filePath.startsWith(prefix))
    .map(filePath => filePath.slice(prefix.length))
    .filter(relativePath => !isExcluded(relativePath, options?.exclude))
    .sort()
    .filter(relativePath => globToRegExp(pattern).test(relativePath));
}

function isExcluded(
  relativePath: string,
  exclude?: (entryPath: string) => boolean
): boolean {
  if (!exclude) return false;
  const segments = relativePath.split('/');
  for (let i = 1; i < segments.length; i++) {
    if (exclude(segments.slice(0, i).join('/'))) return true;
  }
  return exclude(relativePath);
}

/**
 * Converts the glob shapes the tests exercise — a recursive `**` glob with no
 * extension, a recursive glob with an extension, a path-anchored pattern, and
 * a slash-free file name — into a regular expression.
 */
function globToRegExp(glob: string): RegExp {
  const source = glob.replace(/[.+^${}()|[\]\\]|\*\*\/|\*/g, match =>
    match === '**/' ? '(?:.*/)?' : match === '*' ? '[^/]*' : `\\${match}`
  );
  return new RegExp(`^${source}$`);
}

const globMock = fakeFs.glob as unknown as Mock<
  (pattern: string, options?: GlobOptions) => Iterable<string>
>;

beforeEach(() => {
  resetFakeFs();
  fakeFs.directories.add(`${fixtureDir}/src/nested`);
  fakeFs.directories.add(`${fixtureDir}/node_modules/dep`);
  fakeFs.files.set(
    `${fixtureDir}/src/nested/a.ts`,
    'export function alpha() {}\nconst beta = alpha(1);\n'
  );
  fakeFs.files.set(`${fixtureDir}/src/b.md`, 'alpha in docs\n');
  fakeFs.files.set(`${fixtureDir}/src/dup.txt`, 'alpha alpha alpha\n');
  fakeFs.files.set(
    `${fixtureDir}/src/many.txt`,
    `${Array.from({ length: 25 }, (_, i) => `alpha ${i}`).join('\n')}\n`
  );
  fakeFs.files.set(
    `${fixtureDir}/node_modules/dep/index.ts`,
    'export function alpha() {}\n'
  );
  globMock.mockImplementation(globFixture);
});

type GrepInput = Parameters<typeof grep.handle>[0]['input'];
async function matchLocations(
  directoryPath: string,
  input: Omit<GrepInput, 'directoryPath'>
): Promise<string[]> {
  const result = await grep.handle({
    input: { ...input, directoryPath },
    channel: new NotifierChannel<ToolChannelParams>(
      'test',
      { sessionId: 'test-session' },
      () => {}
    ),
    signal: new AbortController().signal,
    agent: { cwd: fixtureDir } as never,
  });
  if (!result.ok) throw new Error(result.error);
  return result.data.data.matches
    .map(m => `${m.filePath.slice(directoryPath.length + 1)}:${m.line}`)
    .sort();
}

describe('grep', () => {
  it('treats the pattern as a regular expression by default', async () => {
    expect(
      await matchLocations(fixtureDir, { pattern: 'function alpha|beta =' })
    ).toEqual(['src/nested/a.ts:1', 'src/nested/a.ts:2']);
  });

  it('resolves a relative directoryPath against the agent cwd', async () => {
    const result = await grep.handle({
      input: { directoryPath: 'grep-test', pattern: 'alpha' },
      channel,
      signal,
      agent: { cwd: '/' } as never,
    });
    if (!result.ok) throw new Error(result.error);
    expect(result.data.data.matches).not.toEqual([]);
    expect(result.data.data.matches[0]!.filePath.startsWith(fixtureDir)).toBe(
      true
    );
  });

  it('matches regex metacharacters literally when isRegex is false', async () => {
    expect(
      await matchLocations(fixtureDir, { pattern: 'alpha(1)', isRegex: false })
    ).toEqual(['src/nested/a.ts:2']);
  });

  it('returns an actionable error for an invalid regex', async () => {
    const result = await grep.handle({
      input: { directoryPath: fixtureDir, pattern: 'alpha(' },
      channel,
      signal,
      agent: { cwd: fixtureDir } as never,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain('isRegex: false');
  });

  it('matches a slash-free filePattern at any depth', async () => {
    expect(
      await matchLocations(fixtureDir, {
        pattern: 'alpha',
        filePattern: '*.ts',
      })
    ).toEqual(['src/nested/a.ts:1', 'src/nested/a.ts:2']);
  });

  it('keeps path-anchored filePatterns relative to the search root', async () => {
    expect(
      await matchLocations(fixtureDir, {
        pattern: 'alpha',
        filePattern: 'src/*.md',
      })
    ).toEqual(['src/b.md:1']);
  });

  it('returns at most one match per line', async () => {
    expect(
      await matchLocations(fixtureDir, {
        pattern: 'alpha',
        filePattern: 'dup.txt',
      })
    ).toEqual(['src/dup.txt:1']);
  });

  it('caps matches per file and reports truncation', async () => {
    const result = await grep.handle({
      input: {
        directoryPath: fixtureDir,
        pattern: 'alpha',
        filePattern: 'many.txt',
      },
      channel,
      signal,
      agent: { cwd: fixtureDir } as never,
    });
    if (!result.ok) throw new Error(result.error);
    expect(result.data.data.matches).toHaveLength(20);
    expect(result.data.context?.truncated).toBe(true);
  });

  it('flags truncation when maxResults is hit', async () => {
    const result = await grep.handle({
      input: { directoryPath: fixtureDir, pattern: 'alpha', maxResults: 2 },
      channel,
      signal,
      agent: { cwd: fixtureDir } as never,
    });
    if (!result.ok) throw new Error(result.error);
    expect(result.data.data.matches).toHaveLength(2);
    expect(result.data.context?.truncated).toBe(true);
  });

  it('lists matching files with outputMode files_with_matches', async () => {
    const result = await grep.handle({
      input: {
        directoryPath: fixtureDir,
        pattern: 'alpha',
        outputMode: 'files_with_matches',
      },
      channel,
      signal,
      agent: { cwd: fixtureDir } as never,
    });
    if (!result.ok) throw new Error(result.error);
    expect(result.data.data.matches).toEqual([]);
    expect(
      result.data.data.files.map(f => f.slice(fixtureDir.length + 1))
    ).toEqual(['src/b.md', 'src/dup.txt', 'src/many.txt', 'src/nested/a.ts']);
    expect(result.data.context?.truncated).toBe(false);
  });
});

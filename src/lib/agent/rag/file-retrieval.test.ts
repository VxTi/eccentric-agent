import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeFs, resetFakeFs } from '@__testutils__/fake-fs';
import {
  extractMentionedPaths,
  resetFileExcerptCache,
  retrieveFileExcerpts,
} from './file-retrieval';

vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const { fakeNodeFsModule } = await import('@__testutils__/fake-fs');
  return fakeNodeFsModule(actual);
});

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

const fixtureDir = '/file-retrieval-test';

beforeEach(() => {
  resetFakeFs();
  resetFileExcerptCache();
  fakeFs.files.set(`${fixtureDir}/real.txt`, 'wombat husbandry basics\n');
  fakeFs.files.set(
    `${fixtureDir}/a.txt`,
    'completely unrelated ordinary words\n'
  );
  fakeFs.files.set(
    `${fixtureDir}/guide.txt`,
    'alpha intro\nbeta details\ngamma summary'
  );
  fakeFs.files.set(`${fixtureDir}/sub/deep.txt`, 'quokka habitat notes');
});

describe('extractMentionedPaths', () => {
  it('extracts each mention in first-seen order', () => {
    expect(
      extractMentionedPaths('look at @src/a.ts and @docs/readme.md please')
    ).toEqual(['src/a.ts', 'docs/readme.md']);
  });

  it('strips trailing punctuation from mentions', () => {
    expect(
      extractMentionedPaths('check @src/a.ts, then @src/b.ts! (and @src/c.ts)')
    ).toEqual(['src/a.ts', 'src/b.ts', 'src/c.ts']);
  });

  it('deduplicates mentions, keeping the first occurrence', () => {
    expect(
      extractMentionedPaths('@a.txt and @a.txt. plus @b.ts then @a.txt)')
    ).toEqual(['a.txt', 'b.ts']);
  });

  it('returns an empty array when there are no mentions', () => {
    expect(extractMentionedPaths('nothing referenced here')).toEqual([]);
  });
});

describe('retrieveFileExcerpts', () => {
  it('ranks the chunk containing the query terms first', async () => {
    const lines = Array.from(
      { length: 100 },
      (_, i) => `line ${i + 1} protocol note`
    );
    lines[54] = 'line 55 protocol note zanzibar zanzibar zanzibar';
    fakeFs.files.set(`${fixtureDir}/notes.md`, `${lines.join('\n')}\n`);

    const excerpt = await retrieveFileExcerpts(
      ['notes.md'],
      'zanzibar protocol',
      fixtureDir
    );

    expect(excerpt).toContain('notes.md (lines 31-70):');
    expect(excerpt!.indexOf('lines 31-70')).toBeLessThan(
      excerpt!.indexOf('lines 1-40')
    );
  });

  it('silently skips files that cannot be read', async () => {
    const excerpt = await retrieveFileExcerpts(
      ['missing.txt', 'real.txt'],
      'wombat husbandry',
      fixtureDir
    );

    expect(excerpt).toContain('real.txt');
    expect(excerpt).not.toContain('missing.txt');
  });

  it('returns undefined when no chunk matches the query', async () => {
    expect(
      await retrieveFileExcerpts(['a.txt'], 'zzzqqqxyzzy', fixtureDir)
    ).toBeUndefined();
  });

  it('wraps the output in the attached-file-context block', async () => {
    const excerpt = await retrieveFileExcerpts(
      ['guide.txt'],
      'gamma',
      fixtureDir
    );

    expect(excerpt).toBeDefined();
    expect(excerpt!.startsWith('<attached-file-context>\n')).toBe(true);
    expect(excerpt!.endsWith('\n</attached-file-context>')).toBe(true);
    expect(excerpt).toContain("not part of the user's written message");
  });

  it('numbers chunk lines with the real file line numbers', async () => {
    const excerpt = await retrieveFileExcerpts(
      ['guide.txt'],
      'gamma',
      fixtureDir
    );

    expect(excerpt).toContain('guide.txt (lines 1-3):');
    expect(excerpt).toContain('2\tbeta details');
    expect(excerpt).toContain('3\tgamma summary');
  });

  it('resolves paths against cwd and reports them relative to cwd', async () => {
    const excerpt = await retrieveFileExcerpts(
      ['sub/deep.txt'],
      'quokka habitat',
      fixtureDir
    );

    expect(excerpt).toContain('sub/deep.txt (lines 1-1):');
    expect(excerpt).not.toContain(fixtureDir);
  });
});

describe('excerpt cache', () => {
  it('reuses the cached chunks when the file is unchanged between calls', async () => {
    await retrieveFileExcerpts(['guide.txt'], 'gamma', fixtureDir);
    const readsAfterFirst = fakeFs.readFile.mock.calls.length;

    await retrieveFileExcerpts(['guide.txt'], 'gamma', fixtureDir);

    expect(fakeFs.readFile.mock.calls.length).toBe(readsAfterFirst);
  });

  it('re-reads a file after it changed on disk', async () => {
    await retrieveFileExcerpts(['guide.txt'], 'gamma', fixtureDir);
    await fakeFs.writeFile(
      `${fixtureDir}/guide.txt`,
      'alpha intro\nbeta details\ngamma summary\ndelta epilogue'
    );

    const excerpt = await retrieveFileExcerpts(
      ['guide.txt'],
      'delta epilogue',
      fixtureDir
    );

    expect(excerpt).toContain('delta epilogue');
  });

  it('re-reads a file that was deleted and recreated', async () => {
    await retrieveFileExcerpts(['guide.txt'], 'gamma', fixtureDir);
    fakeFs.files.delete(`${fixtureDir}/guide.txt`);
    expect(
      await retrieveFileExcerpts(['guide.txt'], 'gamma', fixtureDir)
    ).toBeUndefined();
    await fakeFs.writeFile(
      `${fixtureDir}/guide.txt`,
      'alpha intro\nbeta details\ngamma summary\nzeta finale'
    );

    const excerpt = await retrieveFileExcerpts(
      ['guide.txt'],
      'zeta finale',
      fixtureDir
    );

    expect(excerpt).toContain('zeta finale');
  });
});

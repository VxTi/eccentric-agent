import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { extractMentionedPaths, retrieveFileExcerpts } from './file-retrieval';

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'eccentric-test-'));
});

afterEach(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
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
    await fs.writeFile(path.join(tmpDir, 'notes.md'), `${lines.join('\n')}\n`);

    const excerpt = await retrieveFileExcerpts(
      ['notes.md'],
      'zanzibar protocol',
      tmpDir
    );

    expect(excerpt).toContain('notes.md (lines 31-70):');
    expect(excerpt!.indexOf('lines 31-70')).toBeLessThan(
      excerpt!.indexOf('lines 1-40')
    );
  });

  it('silently skips files that cannot be read', async () => {
    await fs.writeFile(
      path.join(tmpDir, 'real.txt'),
      'wombat husbandry basics\n'
    );

    const excerpt = await retrieveFileExcerpts(
      ['missing.txt', 'real.txt'],
      'wombat husbandry',
      tmpDir
    );

    expect(excerpt).toContain('real.txt');
    expect(excerpt).not.toContain('missing.txt');
  });

  it('returns undefined when no chunk matches the query', async () => {
    await fs.writeFile(
      path.join(tmpDir, 'a.txt'),
      'completely unrelated ordinary words\n'
    );

    expect(
      await retrieveFileExcerpts(['a.txt'], 'zzzqqqxyzzy', tmpDir)
    ).toBeUndefined();
  });

  it('wraps the output in the attached-file-context block', async () => {
    await fs.writeFile(
      path.join(tmpDir, 'guide.txt'),
      'alpha intro\nbeta details\ngamma summary'
    );

    const excerpt = await retrieveFileExcerpts(['guide.txt'], 'gamma', tmpDir);

    expect(excerpt).toBeDefined();
    expect(excerpt!.startsWith('<attached-file-context>\n')).toBe(true);
    expect(excerpt!.endsWith('\n</attached-file-context>')).toBe(true);
    expect(excerpt).toContain("not part of the user's written message");
  });

  it('numbers chunk lines with the real file line numbers', async () => {
    await fs.writeFile(
      path.join(tmpDir, 'guide.txt'),
      'alpha intro\nbeta details\ngamma summary'
    );

    const excerpt = await retrieveFileExcerpts(['guide.txt'], 'gamma', tmpDir);

    expect(excerpt).toContain('guide.txt (lines 1-3):');
    expect(excerpt).toContain('2\tbeta details');
    expect(excerpt).toContain('3\tgamma summary');
  });

  it('resolves paths against cwd and reports them relative to cwd', async () => {
    await fs.mkdir(path.join(tmpDir, 'sub'));
    await fs.writeFile(
      path.join(tmpDir, 'sub', 'deep.txt'),
      'quokka habitat notes'
    );

    const excerpt = await retrieveFileExcerpts(
      ['sub/deep.txt'],
      'quokka habitat',
      tmpDir
    );

    expect(excerpt).toContain('sub/deep.txt (lines 1-1):');
    expect(excerpt).not.toContain(tmpDir);
  });
});

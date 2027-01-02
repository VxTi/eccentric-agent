import { beforeEach, describe, expect, it } from 'vitest';
import {
  mockFilePath,
  mockFs,
  resetMockFs,
} from '@eccentric-agent/utils/__testutils__/mock-fs';
import {
  extractMentionedPaths,
  resetFileExcerptCache,
  retrieveFileExcerpts,
} from './file-retrieval';

const fixtureDir = '/file-retrieval-test';

function writeContentFile(name: string, content: string): void {
  mockFs.files.set(`${fixtureDir}/${name}`, content);
}

function writeLinesFile(
  name: string,
  lineCount: number,
  lineFor: (lineNumber: number) => string
): void {
  const lines = Array.from({ length: lineCount }, (_, i) => lineFor(i + 1));
  writeContentFile(name, `${lines.join('\n')}\n`);
}

function writeFillerLinesFile(
  name: string,
  lineCount: number,
  overrides: Record<number, string> = {},
  fillerWord = 'filler'
): void {
  writeLinesFile(name, lineCount, lineNumber => {
    const override = overrides[lineNumber - 1];
    return override ?? `line ${lineNumber} ${fillerWord}`;
  });
}

function writePaddedLinesFile(
  name: string,
  lineCount: number,
  padLength: number
): void {
  writeLinesFile(
    name,
    lineCount,
    lineNumber => `wombat ${'y'.repeat(padLength)} line ${lineNumber}`
  );
}

async function primeFileExcerptCache(
  names: string[],
  query: string,
  cwd: string
): Promise<void> {
  for (const name of names)
    await retrieveFileExcerpts([mockFilePath(name)], query, cwd);
}

beforeEach(() => {
  resetMockFs();
  resetFileExcerptCache();
  writeContentFile('real.txt', 'wombat husbandry basics\n');
  writeContentFile('a.txt', 'completely unrelated ordinary words\n');
  writeContentFile('guide.txt', 'alpha intro\nbeta details\ngamma summary');
  writeContentFile('sub/deep.txt', 'quokka habitat notes');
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

  it('ignores @ inside words such as emails', () => {
    expect(extractMentionedPaths('email luca@example.com please')).toEqual([]);
  });

  it('stops mentions at punctuation and brackets', () => {
    expect(
      extractMentionedPaths('annotate with @Component({...}) here')
    ).toEqual(['Component']);
  });

  it('matches bare non-path tokens', () => {
    expect(extractMentionedPaths('use @ts-ignore and ask @bob')).toEqual([
      'ts-ignore',
      'bob',
    ]);
  });
});

describe('retrieveFileExcerpts', () => {
  it('ranks the chunk containing the query terms first', async () => {
    writeFillerLinesFile('notes.md', 200, {
      54: 'line 55 zanzibar zanzibar zanzibar',
      134: 'line 135 protocol note',
    });

    const excerpt = await retrieveFileExcerpts(
      [mockFilePath('notes.md')],
      'zanzibar protocol',
      fixtureDir
    );

    expect(excerpt).toContain('notes.md (lines 31-70):');
    expect(excerpt!.indexOf('lines 31-70')).toBeLessThan(
      excerpt!.indexOf('lines 121-160')
    );
  });

  it('merges overlapping selected chunks into one contiguous span', async () => {
    writeFillerLinesFile('notes.md', 100, {
      54: 'line 55 zanzibar rack',
      74: 'line 75 turmeric shelf',
    });

    const excerpt = await retrieveFileExcerpts(
      [mockFilePath('notes.md')],
      'zanzibar turmeric',
      fixtureDir
    );

    expect(excerpt).toContain('notes.md (lines 31-100):');
    expect(excerpt!.match(/\(lines /g)).toHaveLength(1);
  });

  it('caps the number of selected chunks', async () => {
    writeFillerLinesFile('wide.md', 510, {
      4: 'line 5 quokka',
      104: 'line 105 quokka quokka',
      204: 'line 205 quokka quokka quokka',
      314: 'line 315 quokka quokka quokka quokka',
      404: 'line 405 quokka quokka quokka quokka quokka',
      504: 'line 505 quokka quokka quokka quokka quokka quokka',
    });

    const excerpt = await retrieveFileExcerpts(
      [mockFilePath('wide.md')],
      'quokka',
      fixtureDir
    );

    expect(excerpt!.match(/\(lines /g)).toHaveLength(5);
    expect(excerpt).not.toContain('wide.md (lines 1-40)');
  });

  it('caps chunks per file so every mentioned file contributes', async () => {
    writeFillerLinesFile(
      'wide.md',
      510,
      {
        4: 'line 5 quokka',
        104: 'line 105 quokka quokka',
        204: 'line 205 quokka quokka quokka',
        314: 'line 315 quokka quokka quokka quokka',
        404: 'line 405 quokka quokka quokka quokka quokka',
        504: 'line 505 quokka quokka quokka quokka quokka quokka',
      },
      'w'
    );
    writeFillerLinesFile(
      'small.md',
      300,
      { 39: 'line 40 quokka', 239: 'line 240 quokka' },
      'w'
    );

    const excerpt = await retrieveFileExcerpts(
      [mockFilePath('wide.md'), mockFilePath('small.md')],
      'quokka',
      fixtureDir
    );

    expect(excerpt).toContain('wide.md (lines');
    expect(excerpt).toContain('small.md (lines');
    expect(excerpt!.match(/\(lines /g)).toHaveLength(7);
  });

  it('attaches the spans that fit the output budget and drops the rest', async () => {
    writeFillerLinesFile('loud.txt', 40, {}, 'wombat wombat wombat');
    writePaddedLinesFile('huge.txt', 45, 232);

    const excerpt = await retrieveFileExcerpts(
      [mockFilePath('loud.txt'), mockFilePath('huge.txt')],
      'wombat',
      fixtureDir
    );

    expect(excerpt!.match(/\(lines /g)).toHaveLength(1);
    expect(excerpt).toContain('loud.txt (lines');
    expect(excerpt).not.toContain('huge.txt');
  });

  it('silently skips files that cannot be read', async () => {
    const excerpt = await retrieveFileExcerpts(
      [mockFilePath('missing.txt'), mockFilePath('real.txt')],
      'wombat husbandry',
      fixtureDir
    );

    expect(excerpt).toContain('real.txt');
    expect(excerpt).not.toContain('missing.txt');
  });

  it('falls back to the file head when no chunk matches', async () => {
    const excerpt = await retrieveFileExcerpts(
      [mockFilePath('a.txt')],
      'zzzqqqxyzzy',
      fixtureDir
    );

    expect(excerpt).toBeDefined();
    expect(excerpt).toContain('a.txt (lines 1-1):');
    expect(excerpt).toContain('completely unrelated ordinary words');
  });

  it('still attaches nothing when no readable file contributes', async () => {
    expect(
      await retrieveFileExcerpts(
        [mockFilePath('missing.txt')],
        'anything',
        fixtureDir
      )
    ).toBeUndefined();
  });

  it('attaches the head of a zero-match file alongside matches from another file', async () => {
    const excerpt = await retrieveFileExcerpts(
      [mockFilePath('guide.txt'), mockFilePath('a.txt')],
      'gamma',
      fixtureDir
    );

    expect(excerpt).toContain('guide.txt (lines');
    expect(excerpt).toContain('a.txt (lines 1-1):');
    expect(excerpt!.indexOf('guide.txt (lines')).toBeLessThan(
      excerpt!.indexOf('a.txt (lines 1-1)')
    );
  });

  it('wraps the output in the attached-file-context block', async () => {
    const excerpt = await retrieveFileExcerpts(
      [mockFilePath('guide.txt')],
      'gamma',
      fixtureDir
    );

    expect(excerpt).toBeDefined();
    expect(excerpt!.startsWith('<attached-file-context>\n')).toBe(true);
    expect(excerpt!.endsWith('\n</attached-file-context>')).toBe(true);
    expect(excerpt).toContain("not part of the user's written message");
    expect(excerpt).toContain('Their usage is described in the system prompt.');
  });

  it('numbers chunk lines with the real file line numbers', async () => {
    const excerpt = await retrieveFileExcerpts(
      [mockFilePath('guide.txt')],
      'gamma',
      fixtureDir
    );

    expect(excerpt).toContain('guide.txt (lines 1-3):');
    expect(excerpt).toContain('2\tbeta details');
    expect(excerpt).toContain('3\tgamma summary');
  });

  it('resolves paths against cwd and reports them relative to cwd', async () => {
    const excerpt = await retrieveFileExcerpts(
      [mockFilePath('sub/deep.txt')],
      'quokka habitat',
      fixtureDir
    );

    expect(excerpt).toContain('sub/deep.txt (lines 1-1):');
    expect(excerpt).not.toContain(fixtureDir);
  });

  it('does not let the mentioned path itself drive chunk selection', async () => {
    writeFillerLinesFile(
      'hits.md',
      50,
      { 0: 'line 1 the answer is seventeen' },
      'hits.md'
    );

    const excerpt = await retrieveFileExcerpts(
      [mockFilePath('hits.md')],
      'explain hits.md seventeen',
      fixtureDir
    );

    expect(excerpt!.match(/\(lines /g)).toHaveLength(1);
  });

  it('does not strip words that merely contain a mention as a substring', async () => {
    writeFillerLinesFile('a.ts', 80, {
      54: 'line 55 data.ts module exports',
    });

    const excerpt = await retrieveFileExcerpts(
      [mockFilePath('a.ts')],
      'read data.ts and a.ts',
      fixtureDir
    );

    expect(excerpt).toContain('data.ts module exports');
    expect(excerpt).toContain('(lines 31-70)');
    expect(excerpt).not.toContain('lines 1-40');
  });

  it('falls back to the raw query when stripping mentions leaves it empty', async () => {
    writeContentFile('notes.md', 'notes hold the answer');

    const excerpt = await retrieveFileExcerpts(
      [mockFilePath('notes.md')],
      'notes.md',
      fixtureDir
    );

    expect(excerpt).toContain('notes hold the answer');
  });

  it('boosts chunks mentioning the file basename', async () => {
    writeFillerLinesFile('notes.md', 100, {
      54: 'line 55 notes overview',
    });

    const excerpt = await retrieveFileExcerpts(
      [mockFilePath('notes.md')],
      'explain the counter',
      fixtureDir
    );

    expect(excerpt).toContain('line 55 notes overview');
    expect(excerpt).toContain('(lines 31-70)');
    expect(excerpt).not.toContain('lines 1-40');
  });

  it('deduplicates repeated paths', async () => {
    const excerpt = await retrieveFileExcerpts(
      [mockFilePath('real.txt'), mockFilePath('real.txt')],
      'wombat husbandry',
      fixtureDir
    );

    expect(excerpt!.match(/\(lines /g)).toHaveLength(1);
  });

  it('attaches nothing for an empty file', async () => {
    writeContentFile('empty.txt', '');

    expect(
      await retrieveFileExcerpts(
        [mockFilePath('empty.txt')],
        'anything',
        fixtureDir
      )
    ).toBeUndefined();
  });

  it('indexes files with CRLF line endings', async () => {
    writeContentFile(
      'crlf.txt',
      'alpha intro\r\nbeta details\r\ngamma summary'
    );

    const excerpt = await retrieveFileExcerpts(
      [mockFilePath('crlf.txt')],
      'gamma',
      fixtureDir
    );

    expect(excerpt).toContain('crlf.txt (lines 1-3):');
    expect(excerpt).toContain('3\tgamma summary');
  });

  it('attaches nothing when even a single chunk exceeds the output budget', async () => {
    writePaddedLinesFile('huge.txt', 45, 232);

    expect(
      await retrieveFileExcerpts(
        [mockFilePath('huge.txt')],
        'wombat',
        fixtureDir
      )
    ).toBeUndefined();
  });

  it('skips files above the size cap', async () => {
    writeContentFile('big.log', 'wombat haystack '.repeat(100_000));

    expect(
      await retrieveFileExcerpts(
        [mockFilePath('big.log')],
        'wombat',
        fixtureDir
      )
    ).toBeUndefined();
  });

  it('skips binary files', async () => {
    writeContentFile('blob.bin', 'wombat\x00husbandry');

    expect(
      await retrieveFileExcerpts(
        [mockFilePath('blob.bin')],
        'wombat',
        fixtureDir
      )
    ).toBeUndefined();
  });

  it('skips minified files with overlong lines', async () => {
    writeContentFile('bundle.js', `wombat husbandry ${'x'.repeat(5000)}`);

    expect(
      await retrieveFileExcerpts(
        [mockFilePath('bundle.js')],
        'wombat',
        fixtureDir
      )
    ).toBeUndefined();
  });
});

describe('excerpt cache', () => {
  it('reuses the cached chunks when the file is unchanged between calls', async () => {
    await retrieveFileExcerpts(
      [mockFilePath('guide.txt')],
      'gamma',
      fixtureDir
    );
    const readsAfterFirst = mockFs.readFile.mock.calls.length;

    await retrieveFileExcerpts(
      [mockFilePath('guide.txt')],
      'gamma',
      fixtureDir
    );

    expect(mockFs.readFile.mock.calls.length).toBe(readsAfterFirst);
  });

  it('re-reads a file after it changed on disk', async () => {
    await retrieveFileExcerpts(
      [mockFilePath('guide.txt')],
      'gamma',
      fixtureDir
    );
    await mockFs.writeFile(
      `${fixtureDir}/guide.txt`,
      'alpha intro\nbeta details\ngamma summary\ndelta epilogue'
    );

    const excerpt = await retrieveFileExcerpts(
      [mockFilePath('guide.txt')],
      'delta epilogue',
      fixtureDir
    );

    expect(excerpt).toContain('delta epilogue');
  });

  it('re-reads a file that was deleted and recreated', async () => {
    await retrieveFileExcerpts(
      [mockFilePath('guide.txt')],
      'gamma',
      fixtureDir
    );
    mockFs.files.delete(`${fixtureDir}/guide.txt`);
    expect(
      await retrieveFileExcerpts(
        [mockFilePath('guide.txt')],
        'gamma',
        fixtureDir
      )
    ).toBeUndefined();
    await mockFs.writeFile(
      `${fixtureDir}/guide.txt`,
      'alpha intro\nbeta details\ngamma summary\nzeta finale'
    );

    const excerpt = await retrieveFileExcerpts(
      [mockFilePath('guide.txt')],
      'zeta finale',
      fixtureDir
    );

    expect(excerpt).toContain('zeta finale');
  });

  it('evicts the oldest entry once the cache exceeds its limit', async () => {
    const names = Array.from({ length: 257 }, (_, i) => `evict-${i}.txt`);
    names.forEach((name, i) =>
      writeContentFile(name, `eviction marker ${i}\n`)
    );

    await primeFileExcerptCache(names, 'eviction marker', fixtureDir);
    const readsAfterWarmup = mockFs.readFile.mock.calls.length;

    await retrieveFileExcerpts(
      [mockFilePath('evict-0.txt')],
      'eviction marker',
      fixtureDir
    );

    expect(mockFs.readFile.mock.calls.length).toBe(readsAfterWarmup + 1);
  });

  it('keeps a recently used entry over an untouched older one', async () => {
    const names = Array.from({ length: 256 }, (_, i) => `evict-${i}.txt`);
    names.forEach((name, i) =>
      writeContentFile(name, `eviction marker ${i}\n`)
    );

    await primeFileExcerptCache(names, 'eviction marker', fixtureDir);
    const readsAfterWarmup = mockFs.readFile.mock.calls.length;

    await retrieveFileExcerpts(
      [mockFilePath('evict-0.txt')],
      'eviction marker',
      fixtureDir
    );

    writeContentFile('evict-256.txt', 'eviction marker 256\n');
    await retrieveFileExcerpts(
      [mockFilePath('evict-256.txt')],
      'eviction marker',
      fixtureDir
    );
    expect(mockFs.readFile.mock.calls.length).toBe(readsAfterWarmup + 1);

    await retrieveFileExcerpts(
      [mockFilePath('evict-0.txt')],
      'eviction marker',
      fixtureDir
    );
    expect(mockFs.readFile.mock.calls.length).toBe(readsAfterWarmup + 1);
  });
});

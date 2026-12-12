import { describe, expect, it } from 'vitest';

import { parseUnifiedDiffRows } from './unified-diff';

const MODIFIED_FILE_DIFF = [
  'diff --git a/sample.ts b/sample.ts',
  'index 1a2b3c4..5d6e7f8 100644',
  '--- a/sample.ts',
  '+++ b/sample.ts',
  '@@ -2,3 +2,3 @@',
  ' two',
  '-three',
  '+THREE',
  ' four',
].join('\n');

const NEW_FILE_DIFF = [
  'diff --git a/fresh.txt b/fresh.txt',
  'new file mode 100644',
  'index 0000000..a1b2c3d',
  '--- /dev/null',
  '+++ b/fresh.txt',
  '@@ -0,0 +1,3 @@',
  '+hello',
  '+world',
  '+',
].join('\n');

const DELETED_FILE_DIFF = [
  'diff --git a/gone.md b/gone.md',
  'deleted file mode 100644',
  'index 9c8d7e6..0000000',
  '--- a/gone.md',
  '+++ /dev/null',
  '@@ -1,2 +0,0 @@',
  '-goodbye',
  '-cruel world',
].join('\n');

const BINARY_FILE_DIFF = [
  'diff --git a/logo.png b/logo.png',
  'index 0000000..1111111 100644',
  'Binary files a/logo.png and b/logo.png differ',
].join('\n');

const MODE_ONLY_DIFF = [
  'diff --git a/run.sh b/run.sh',
  'old mode 100644',
  'new mode 100755',
].join('\n');

const NO_NEWLINE_DIFF = [
  'diff --git a/config.ini b/config.ini',
  'index abcdef0..1234567 100644',
  '--- a/config.ini',
  '+++ b/config.ini',
  '@@ -1 +1 @@',
  '-key=value',
  '+key=value2',
  '\\ No newline at end of file',
].join('\n');

const MULTI_HUNK_DIFF = [
  'diff --git a/long.txt b/long.txt',
  'index 0000000..ffffffff 100644',
  '--- a/long.txt',
  '+++ b/long.txt',
  '@@ -1,3 +1,3 @@',
  ' one',
  '-two',
  '+TWO',
  ' three',
  '@@ -10,3 +10,3 @@',
  ' ten',
  '-eleven',
  '+ELEVEN',
  ' twelve',
].join('\n');

const collapsedRow = [
  { value: '', collapsed: true },
  { value: '', collapsed: true },
];

describe('parseUnifiedDiffRows', () => {
  it('lays out a modification hunk as collapsed gap, context and paired change rows', () => {
    const results = parseUnifiedDiffRows(MODIFIED_FILE_DIFF);

    expect(results).toEqual([
      {
        filePath: 'sample.ts',
        rows: [
          collapsedRow,
          [
            { value: 'two', lineNumberOriginal: 2 },
            { value: 'two', lineNumberModified: 2 },
          ],
          [
            {
              value: 'three',
              removed: true,
              lineNumberOriginal: 3,
            },
            { value: 'THREE', added: true, lineNumberModified: 3 },
          ],
          [
            { value: 'four', lineNumberOriginal: 4 },
            { value: 'four', lineNumberModified: 4 },
          ],
        ],
        lineCounts: { previous: 4, current: 4 },
      },
    ]);
  });

  it('lays out a new file as empty-left rows carrying the added lines', () => {
    const results = parseUnifiedDiffRows(NEW_FILE_DIFF);

    expect(results).toEqual([
      {
        filePath: 'fresh.txt',
        rows: [
          [
            { value: '' },
            { value: 'hello', added: true, lineNumberModified: 1 },
          ],
          [
            { value: '' },
            { value: 'world', added: true, lineNumberModified: 2 },
          ],
          [{ value: '' }, { value: '', added: true, lineNumberModified: 3 }],
        ],
        lineCounts: { previous: 0, current: 3 },
      },
    ]);
  });

  it('lays out a deleted file as removed rows with an empty right side and the old path', () => {
    const results = parseUnifiedDiffRows(DELETED_FILE_DIFF);

    expect(results).toEqual([
      {
        filePath: 'gone.md',
        rows: [
          [
            {
              value: 'goodbye',
              removed: true,
              lineNumberOriginal: 1,
            },
            { value: '' },
          ],
          [
            {
              value: 'cruel world',
              removed: true,
              lineNumberOriginal: 2,
            },
            { value: '' },
          ],
        ],
        lineCounts: { previous: 2, current: 0 },
      },
    ]);
  });

  it('inserts a single collapsed row for the gap between hunks', () => {
    const results = parseUnifiedDiffRows(MULTI_HUNK_DIFF);

    expect(results).toEqual([
      {
        filePath: 'long.txt',
        rows: [
          [
            { value: 'one', lineNumberOriginal: 1 },
            { value: 'one', lineNumberModified: 1 },
          ],
          [
            { value: 'two', removed: true, lineNumberOriginal: 2 },
            { value: 'TWO', added: true, lineNumberModified: 2 },
          ],
          [
            { value: 'three', lineNumberOriginal: 3 },
            { value: 'three', lineNumberModified: 3 },
          ],
          collapsedRow,
          [
            { value: 'ten', lineNumberOriginal: 10 },
            { value: 'ten', lineNumberModified: 10 },
          ],
          [
            { value: 'eleven', removed: true, lineNumberOriginal: 11 },
            { value: 'ELEVEN', added: true, lineNumberModified: 11 },
          ],
          [
            { value: 'twelve', lineNumberOriginal: 12 },
            { value: 'twelve', lineNumberModified: 12 },
          ],
        ],
        lineCounts: { previous: 12, current: 12 },
      },
    ]);
  });

  it('counts lines of headers that omit the count', () => {
    const results = parseUnifiedDiffRows(NO_NEWLINE_DIFF);

    expect(results).toEqual([
      {
        filePath: 'config.ini',
        rows: [
          [
            {
              value: 'key=value',
              removed: true,
              lineNumberOriginal: 1,
            },
            { value: 'key=value2', added: true, lineNumberModified: 1 },
          ],
        ],
        lineCounts: { previous: 1, current: 1 },
      },
    ]);
  });

  it('skips binary and mode-only sections and keeps the rest in order', () => {
    const diffText = [
      BINARY_FILE_DIFF,
      MODE_ONLY_DIFF,
      MODIFIED_FILE_DIFF,
    ].join('\n');

    const results = parseUnifiedDiffRows(diffText);

    expect(results.map(result => result.filePath)).toEqual(['sample.ts']);
  });

  it('returns one result per file section, in order of appearance', () => {
    const diffText = [
      MODIFIED_FILE_DIFF,
      NEW_FILE_DIFF,
      DELETED_FILE_DIFF,
    ].join('\n');

    const results = parseUnifiedDiffRows(diffText);

    expect(results.map(result => result.filePath)).toEqual([
      'sample.ts',
      'fresh.txt',
      'gone.md',
    ]);
  });

  it('returns an empty list for text without any file sections', () => {
    expect(parseUnifiedDiffRows('nothing to see here')).toEqual([]);
  });

  it('parses only the sections whose path is wanted', () => {
    const diffText = [
      MODIFIED_FILE_DIFF,
      DELETED_FILE_DIFF,
      NEW_FILE_DIFF,
    ].join('\n');

    const results = parseUnifiedDiffRows(diffText, new Set(['gone.md']));

    expect(results.map(result => result.filePath)).toEqual(['gone.md']);
  });

  it('parses every section when no wanted paths are given', () => {
    const diffText = [MODIFIED_FILE_DIFF, NEW_FILE_DIFF].join('\n');

    const results = parseUnifiedDiffRows(diffText);

    expect(results.map(result => result.filePath)).toEqual([
      'sample.ts',
      'fresh.txt',
    ]);
  });
});

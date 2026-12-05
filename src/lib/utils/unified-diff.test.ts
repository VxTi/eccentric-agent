import { describe, expect, it } from 'vitest';

import { parseUnifiedDiff } from './unified-diff';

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

describe('parseUnifiedDiff', () => {
  it('reconstructs both sides of a one-hunk modification, with untouched lines as empty strings', () => {
    const results = parseUnifiedDiff(MODIFIED_FILE_DIFF);

    expect(results).toEqual([
      {
        filePath: 'sample.ts',
        before: '\ntwo\nthree\nfour',
        after: '\ntwo\nTHREE\nfour',
      },
    ]);
  });

  it('reconstructs a new file with an empty before side', () => {
    const results = parseUnifiedDiff(NEW_FILE_DIFF);

    expect(results).toEqual([
      {
        filePath: 'fresh.txt',
        before: '',
        after: 'hello\nworld\n',
      },
    ]);
  });

  it('reconstructs a deleted file with an empty after side and the old path', () => {
    const results = parseUnifiedDiff(DELETED_FILE_DIFF);

    expect(results).toEqual([
      {
        filePath: 'gone.md',
        before: 'goodbye\ncruel world',
        after: '',
      },
    ]);
  });

  it('returns one result per file section, in order of appearance', () => {
    const diffText = [
      MODIFIED_FILE_DIFF,
      NEW_FILE_DIFF,
      DELETED_FILE_DIFF,
    ].join('\n');

    const results = parseUnifiedDiff(diffText);

    expect(results.map(result => result.filePath)).toEqual([
      'sample.ts',
      'fresh.txt',
      'gone.md',
    ]);
    expect(results).toHaveLength(3);
    expect(results[0]?.after).toContain('THREE');
    expect(results[1]?.before).toBe('');
    expect(results[2]?.after).toBe('');
  });

  it('skips binary and mode-only sections', () => {
    const diffText = [
      BINARY_FILE_DIFF,
      MODE_ONLY_DIFF,
      MODIFIED_FILE_DIFF,
    ].join('\n');

    const results = parseUnifiedDiff(diffText);

    expect(results).toEqual([
      {
        filePath: 'sample.ts',
        before: '\ntwo\nthree\nfour',
        after: '\ntwo\nTHREE\nfour',
      },
    ]);
  });

  it('ignores "No newline at end of file" markers', () => {
    const results = parseUnifiedDiff(NO_NEWLINE_DIFF);

    expect(results).toEqual([
      {
        filePath: 'config.ini',
        before: 'key=value',
        after: 'key=value2',
      },
    ]);
  });

  it('reconstructs a multi-hunk file, leaving the gap between hunks empty on both sides', () => {
    const results = parseUnifiedDiff(MULTI_HUNK_DIFF);

    const gap = ['', '', '', '', '', ''];
    const expectedBefore = [
      'one',
      'two',
      'three',
      ...gap,
      'ten',
      'eleven',
      'twelve',
    ].join('\n');
    const expectedAfter = [
      'one',
      'TWO',
      'three',
      ...gap,
      'ten',
      'ELEVEN',
      'twelve',
    ].join('\n');

    expect(results).toEqual([
      {
        filePath: 'long.txt',
        before: expectedBefore,
        after: expectedAfter,
      },
    ]);
  });

  it('returns an empty list for text without any file sections', () => {
    expect(parseUnifiedDiff('nothing to see here')).toEqual([]);
  });
});

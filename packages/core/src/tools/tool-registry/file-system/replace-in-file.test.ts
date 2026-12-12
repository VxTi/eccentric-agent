import * as stringUtils from '@eccentric-agent/utils';
import type { ToolChannelParams } from '../../tool-definition';
import {
  type Result,
  type SuccessResult,
  MessagePartType,
  type DiffMessagePart,
} from '@eccentric-agent/utils';
import { withoutFormatting } from '../../../../../tui/src/__testutils__/rendering-fixtures';
import type { Agent } from '../../../agent';
import type { AgentBase } from '../../../agent-base';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { numberedFile } from '../../../../../utils/src/__testutils__/numbered-text';
import { listenerCount } from 'node:events';
import * as path from 'node:path';
import { NotifierChannel } from '../../../events';
import { createAgent } from '../../../__testutils__/agent-fixtures';
import { readFile } from './read-file';
import { renderMessageLines } from '../../../../../tui/src/terminal-markdown-renderer/markdown-renderer';
import { replaceInFile } from './replace-in-file';
import {
  fakeFs,
  resetFakeFs,
} from '../../../../../utils/src/__testutils__/fake-fs';

vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const { fakeNodeFsModule } =
    await import('../../../../../utils/src/__testutils__/fake-fs');
  return fakeNodeFsModule(actual);
});

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const { fakeNodeFsPromisesModule } =
    await import('../../../../../utils/src/__testutils__/fake-fs');
  return fakeNodeFsPromisesModule(actual);
});

vi.mock('fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('fs/promises')>();
  const { fakeNodeFsPromisesModule } =
    await import('../../../../../utils/src/__testutils__/fake-fs');
  return fakeNodeFsPromisesModule(actual);
});

const channel = new NotifierChannel<ToolChannelParams>('test', () => {});
const signal = new AbortController().signal;

/**
 * Ten numbered lines, terminated by a newline — the shape every fixture in
 * this family starts from.
 */
const FIXTURE_CONTENT = numberedFile(10);

/** Long enough that every concurrent call's read starts before any call writes. */
const SLOW_READ_MS = 50;

let counter = 0;

/** A file name unique within the run, so parallel tests cannot collide. */
function nextFixturePath(directoryPath: string): string {
  return path.join(directoryPath, `fixture-${++counter}.txt`);
}

/** Fresh fixture per test; a read is required first so the file cache is warm. */
async function prepareFixture(
  agent: AgentBase,
  directoryPath: string
): Promise<string> {
  const filePath = nextFixturePath(directoryPath);
  fakeFs.files.set(filePath, FIXTURE_CONTENT);
  expectOk(
    await readFile.handle({ input: { filePath }, channel, signal, agent })
  );
  return filePath;
}

/**
 * Same as {@link prepareFixture}, but with a stable file name: tests that feed
 * `basename(filePath)` into a snapshot must not churn when other tests are
 * added and the shared counter shifts.
 */
async function prepareNamedFixture(
  agent: AgentBase,
  directoryPath: string,
  fileName: string
): Promise<string> {
  const filePath = path.join(directoryPath, fileName);
  fakeFs.files.set(filePath, FIXTURE_CONTENT);
  expectOk(
    await readFile.handle({ input: { filePath }, channel, signal, agent })
  );
  return filePath;
}

/**
 * Fixture with an explicit line list, so a test can repeat line content.
 * Written exactly as joined: a trailing `''` element produces the file's
 * trailing newline, so tests control that state explicitly.
 */
function prepareLines(
  directoryPath: string,
  ...lines: string[]
): Promise<string> {
  const filePath = nextFixturePath(directoryPath);
  fakeFs.files.set(filePath, lines.join('\n'));
  return Promise.resolve(filePath);
}

const LETTERS = 'abcdefghijklmnopqrstuvwxyz';

/** 32-bit mixing hash, so a generated fixture needs no shared seed state. */
function mix(state: number): number {
  let x = state;
  x = Math.imul(x ^ (x >>> 16), 2246822519);
  x = Math.imul(x ^ (x >>> 13), 3266489917);
  return (x ^ (x >>> 16)) >>> 0;
}

/** Deterministic `length` letters, distinct per index and free of whitespace. */
function pseudoRandomLine(index: number, length: number): string {
  let state = mix(index + 1);
  let out = '';
  for (let i = 0; i < length; i++) {
    state = mix(state);
    out += LETTERS[state % LETTERS.length] ?? 'a';
  }
  return out;
}

/** Same length, one character different: a fuzzy match for that line alone. */
function withFirstCharacterChanged(line: string): string {
  return `${line.startsWith('a') ? 'b' : 'a'}${line.slice(1)}`;
}

async function readLines(filePath: string): Promise<string[]> {
  const content = await fakeFs.readFile(filePath);
  return content.split('\n');
}

/** Snapshots key on the basename, never on the fixture directory. */
function snapshotable<T extends { filePath: string }>(data: T): T {
  return { ...data, filePath: path.basename(data.filePath) };
}

function expectOk<T, E = string>(result: Result<T, E>): SuccessResult<T> {
  expect.assert(result.ok);
  return result;
}

function expectError<T, E = string>(result: Result<T, E>): E {
  expect.assert(!result.ok);
  return result.error;
}

const tmpDir = '/replace-in-file-test';
const agent: Agent = createAgent(tmpDir);

beforeEach(() => {
  resetFakeFs();
  vi.restoreAllMocks();
});

describe('replace_in_file', () => {
  it('applies an exact single-occurrence replacement', async () => {
    const filePath = await prepareNamedFixture(
      agent,
      tmpDir,
      'exact-replacement.txt'
    );

    const result = expectOk(
      await replaceInFile.handle({
        input: {
          filePath,
          oldString: 'line 4\nline 5',
          newString: 'FOUR',
        },
        channel,
        signal,
        agent,
      })
    );

    expect(result.data.data.startLine).toBe(4);
    expect(result.data.data.matchKind).toBe('exact');
    expect(snapshotable(result.data.data)).toMatchSnapshot();

    expect(await fakeFs.readFile(filePath)).toBe(
      'line 1\nline 2\nline 3\nFOUR\nline 6\nline 7\nline 8\nline 9\nline 10\n'
    );
  });

  it('grows the file when the replacement spans more lines than the match', async () => {
    const filePath = await prepareFixture(agent, tmpDir);

    const result = expectOk(
      await replaceInFile.handle({
        input: {
          filePath,
          oldString: 'line 5',
          newString: 'FIVE A\nFIVE B\nFIVE C',
        },
        channel,
        signal,
        agent,
      })
    );

    expect(result.data.data.startLine).toBe(5);
    expect(await readLines(filePath)).toEqual([
      'line 1',
      'line 2',
      'line 3',
      'line 4',
      'FIVE A',
      'FIVE B',
      'FIVE C',
      'line 6',
      'line 7',
      'line 8',
      'line 9',
      'line 10',
      '',
    ]);
  });

  it('deletes the match when `newString` is empty', async () => {
    const filePath = await prepareFixture(agent, tmpDir);

    const result = expectOk(
      await replaceInFile.handle({
        input: {
          filePath,
          oldString: 'line 5\nline 6\n',
          newString: '',
        },
        channel,
        signal,
        agent,
      })
    );

    expect(result.data.data.matchKind).toBe('exact');
    expect(await fakeFs.readFile(filePath)).toBe(
      'line 1\nline 2\nline 3\nline 4\nline 7\nline 8\nline 9\nline 10\n'
    );
  });

  it('replaces within a single line (inline edit)', async () => {
    const filePath = await prepareFixture(agent, tmpDir);

    const result = expectOk(
      await replaceInFile.handle({
        input: {
          filePath,
          oldString: 'line 5',
          newString: 'line 5 (edited)',
        },
        channel,
        signal,
        agent,
      })
    );

    expect(result.data.data.matchKind).toBe('exact');
    const lines = await readLines(filePath);
    expect(lines[4]).toBe('line 5 (edited)');
    expect(lines.filter(line => line === 'line 5')).toHaveLength(0);
  });

  it('rejects an ambiguous oldString and leaves the file unchanged', async () => {
    const filePath = await prepareLines(tmpDir, 'x', 'a', 'x', 'b', '');
    const before = await fakeFs.readFile(filePath);

    const error = expectError(
      await replaceInFile.handle({
        input: { filePath, oldString: 'x', newString: 'Y' },
        channel,
        signal,
        agent,
      })
    );

    expect(error).toContain('`oldString` matches 2 times');
    expect(error).toContain('lines 1, 3');
    expect(await fakeFs.readFile(filePath)).toBe(before);
  });

  it('lists at most five matching line numbers', async () => {
    const filePath = await prepareLines(
      tmpDir,
      'x',
      'x',
      'x',
      'x',
      'x',
      'x',
      'x'
    );

    const error = expectError(
      await replaceInFile.handle({
        input: { filePath, oldString: 'x', newString: 'Y' },
        channel,
        signal,
        agent,
      })
    );

    expect(error).toContain('matches 7 times');
    expect(error).toContain('(lines 1, 2, 3, 4, 5)');
  });

  it('numbers every ambiguous match, including one at index 0', async () => {
    const filePath = await prepareLines(tmpDir, 'x', '', 'x', '', 'x', '');

    const error = expectError(
      await replaceInFile.handle({
        input: { filePath, oldString: 'x', newString: 'Y' },
        channel,
        signal,
        agent,
      })
    );

    expect(error).toContain('matches 3 times');
    expect(error).toContain('lines 1, 3, 5');
  });

  it('reports line 1 for a match at the very start of a multi-line file', async () => {
    const filePath = await prepareLines(tmpDir, 'first', 'second', 'third', '');

    const result = expectOk(
      await replaceInFile.handle({
        input: { filePath, oldString: 'first', newString: 'FIRST' },
        channel,
        signal,
        agent,
      })
    );

    expect(result.data.data.matchKind).toBe('exact');
    expect(result.data.data.startLine).toBe(1);
  });

  it('reports startLine 1 for a match at index 0 and 3 for a line-3 match', async () => {
    const filePath = await prepareLines(tmpDir, 'alpha', 'beta', 'gamma', '');

    const first = expectOk(
      await replaceInFile.handle({
        input: { filePath, oldString: 'alpha', newString: 'ALPHA' },
        channel,
        signal,
        agent,
      })
    );
    expect(first.data.data.matchKind).toBe('exact');
    expect(first.data.data.startLine).toBe(1);

    const third = expectOk(
      await replaceInFile.handle({
        input: { filePath, oldString: 'gamma', newString: 'GAMMA' },
        channel,
        signal,
        agent,
      })
    );
    expect(third.data.data.matchKind).toBe('exact');
    expect(third.data.data.startLine).toBe(3);
  });

  it('matches whole lines ignoring indentation and re-indents the replacement', async () => {
    // Tab-indented on disk so that no indentation variant of `oldString` can
    // match exactly as a substring; only the whole-line fallback can apply.
    const filePath = await prepareLines(
      tmpDir,
      'function f() {',
      '\treturn 1;',
      '}',
      ''
    );

    const result = expectOk(
      await replaceInFile.handle({
        input: {
          filePath,
          oldString: '  return 1;',
          newString: '  return 2;',
        },
        channel,
        signal,
        agent,
      })
    );

    expect(result.data.data.matchKind).toBe('whitespace');
    expect(result.data.data.startLine).toBe(2);
    expect(await fakeFs.readFile(filePath)).toBe(
      'function f() {\n\treturn 2;\n}\n'
    );
  });

  it('rejects an ambiguous whitespace-lenient match and leaves the file unchanged', async () => {
    const filePath = await prepareLines(tmpDir, 'a', 'b', 'a', 'b');
    const before = await fakeFs.readFile(filePath);

    const error = expectError(
      await replaceInFile.handle({
        input: { filePath, oldString: '  a\n  b', newString: 'X' },
        channel,
        signal,
        agent,
      })
    );

    expect(error).toContain('(ignoring indentation) matches 2 times');
    expect(error).toContain('lines 1, 3');
    expect(await fakeFs.readFile(filePath)).toBe(before);
  });

  it('replaces every exact occurrence when `replaceAll` is set', async () => {
    const filePath = await prepareLines(tmpDir, 'x', 'a', 'x', 'b', 'x', '');

    const result = expectOk(
      await replaceInFile.handle({
        input: { filePath, oldString: 'x', newString: 'Y', replaceAll: true },
        channel,
        signal,
        agent,
      })
    );

    expect(result.data.data.occurrences).toBe(3);
    expect(result.data.data.startLine).toBe(1);
    expect(await fakeFs.readFile(filePath)).toBe('Y\na\nY\nb\nY\n');
  });

  it('suggests `replaceAll` when rejecting an ambiguous match', async () => {
    const filePath = await prepareLines(tmpDir, 'x', 'x', '');

    const error = expectError(
      await replaceInFile.handle({
        input: { filePath, oldString: 'x', newString: 'Y' },
        channel,
        signal,
        agent,
      })
    );

    expect(error).toContain('set `replaceAll`');
  });

  it('replaces every whitespace-lenient occurrence when `replaceAll` is set', async () => {
    const filePath = await prepareLines(
      tmpDir,
      '\ta',
      '\tb',
      'c',
      '\ta',
      '\tb',
      ''
    );

    const result = expectOk(
      await replaceInFile.handle({
        input: {
          filePath,
          oldString: 'a\nb',
          newString: 'X',
          replaceAll: true,
        },
        channel,
        signal,
        agent,
      })
    );

    expect(result.data.data.matchKind).toBe('whitespace');
    expect(result.data.data.occurrences).toBe(2);
    expect(await fakeFs.readFile(filePath)).toBe('\tX\nc\n\tX\n');
  });

  it('fuzzy-matches lines edited since the file was read', async () => {
    const filePath = await prepareLines(
      tmpDir,
      'function total(items) {',
      '  const sum = items.reduce((acc, item) => acc + item.price, 0);',
      '  return Math.round(sum * 100) / 100;',
      '}',
      ''
    );

    const result = expectOk(
      await replaceInFile.handle({
        input: {
          filePath,
          oldString:
            '  const sum = items.reduce((acc, item) => acc + item.cost, 0);\n' +
            '  return Math.round(sum * 100) / 100;',
          newString: '  return sumPrices(items);',
        },
        channel,
        signal,
        agent,
      })
    );

    expect(result.data.data.matchKind).toBe('fuzzy');
    expect(result.data.data.startLine).toBe(2);
    expect(result.data.data.similarity).toBeGreaterThanOrEqual(0.9);
    expect(await fakeFs.readFile(filePath)).toBe(
      'function total(items) {\n  return sumPrices(items);\n}\n'
    );
  });

  it('rejects a fuzzy match that resembles several places', async () => {
    const filePath = await prepareLines(
      tmpDir,
      'const firstValue = compute(alpha);',
      'other',
      'const firstValue = compute(alpha);',
      ''
    );
    const before = await fakeFs.readFile(filePath);

    const error = expectError(
      await replaceInFile.handle({
        input: {
          filePath,
          oldString: 'const firstValue = compute(alphb);',
          newString: 'X',
        },
        channel,
        signal,
        agent,
      })
    );

    expect(error).toContain('resembles 2 places (lines 1, 3)');
    expect(await fakeFs.readFile(filePath)).toBe(before);
  });

  it('rejects a fuzzy match resembling two places whose better candidate is not the earliest', async () => {
    // Lines 8-9 are one character off and lines 3-4 two, so the candidates are
    // visited best-first: the lower-index run arrives *after* the higher-index
    // one, yet it resembles the oldString just as little and must be counted.
    const filePath = await prepareLines(
      tmpDir,
      'function invoice(order) {',
      '  return finalize(order);',
      '  const totalAmount = computePrice(orde);',
      '  const shippingAmount = computeRte(order);',
      '  // unrelated note',
      '}',
      'function receipt(order) {',
      '  const totalAmount = computePrice(order);',
      '  const shippingAmount = computeRate(orders);',
      '}',
      ''
    );
    const before = await fakeFs.readFile(filePath);

    const error = expectError(
      await replaceInFile.handle({
        input: {
          filePath,
          oldString:
            '  const totalAmount = computePrice(order);\n' +
            '  const shippingAmount = computeRate(order);',
          newString: 'X',
        },
        channel,
        signal,
        agent,
      })
    );

    expect(error).toContain('resembles 2 places (lines 3, 8)');
    expect(await fakeFs.readFile(filePath)).toBe(before);
  });

  it('does not fuzzy-match text that differs too much', async () => {
    const filePath = await prepareLines(tmpDir, 'const value = 1;', '');

    const error = expectError(
      await replaceInFile.handle({
        input: { filePath, oldString: 'let other = 2;', newString: 'X' },
        channel,
        signal,
        agent,
      })
    );

    expect(error).toContain('was not found');
  });

  it('never fuzzy-matches when `replaceAll` is set', async () => {
    const filePath = await prepareLines(
      tmpDir,
      'const firstValue = compute(alpha);',
      ''
    );

    const error = expectError(
      await replaceInFile.handle({
        input: {
          filePath,
          oldString: 'const firstValue = compute(alphb);',
          newString: 'X',
          replaceAll: true,
        },
        channel,
        signal,
        agent,
      })
    );

    expect(error).toContain('fuzzy matching is not applied with `replaceAll`');
  });

  it('rejects an oldString that is not found at all and leaves the file unchanged', async () => {
    const filePath = await prepareFixture(agent, tmpDir);
    const before = await fakeFs.readFile(filePath);

    const error = expectError(
      await replaceInFile.handle({
        input: { filePath, oldString: 'no such line', newString: 'Y' },
        channel,
        signal,
        agent,
      })
    );

    expect(error).toContain('was not found');
    expect(error).toContain('re-read it and retry');
    expect(await fakeFs.readFile(filePath)).toBe(before);
  });

  it('matches a multi-line oldString sent with \\n into a CRLF file and keeps CRLF endings', async () => {
    const filePath = nextFixturePath(tmpDir);
    fakeFs.files.set(filePath, 'a\r\nb\r\nc\r\n');

    const result = expectOk(
      await replaceInFile.handle({
        input: {
          filePath,
          oldString: 'b\nc',
          newString: 'X\nY',
        },
        channel,
        signal,
        agent,
      })
    );

    expect(result.data.data.matchKind).toBe('exact');
    expect(result.data.data.startLine).toBe(2);
    expect(await fakeFs.readFile(filePath)).toBe('a\r\nX\r\nY\r\n');
  });

  it('writes a multi-line newString into a CRLF file with CRLF endings', async () => {
    const filePath = nextFixturePath(tmpDir);
    fakeFs.files.set(filePath, 'a\r\nb\r\nc\r\n');

    expectOk(
      await replaceInFile.handle({
        input: { filePath, oldString: 'b', newString: 'X\nY' },
        channel,
        signal,
        agent,
      })
    );

    expect(await fakeFs.readFile(filePath)).toBe('a\r\nX\r\nY\r\nc\r\n');
  });

  it('rejects an edit that leaves the file unchanged and writes nothing', async () => {
    const filePath = await prepareLines(
      tmpDir,
      'function f() {',
      '\treturn 1;',
      '}',
      ''
    );
    const before = await fakeFs.readFile(filePath);

    const error = expectError(
      await replaceInFile.handle({
        input: { filePath, oldString: 'return 1; ', newString: 'return 1;' },
        channel,
        signal,
        agent,
      })
    );

    expect(error).toContain('leaves the file unchanged');
    expect(await fakeFs.readFile(filePath)).toBe(before);
  });

  it('reports a whitespace-fallback match that leaves the file unchanged', async () => {
    const filePath = nextFixturePath(tmpDir);
    fakeFs.files.set(filePath, 'function f() {\n\treturn 1;\n}\n');
    const before = await fakeFs.readFile(filePath);

    const error = expectError(
      await replaceInFile.handle({
        input: {
          filePath,
          oldString: '  return 1;',
          newString: '\treturn 1;',
        },
        channel,
        signal,
        agent,
      })
    );

    expect(error).toContain('re-indented before comparison');
    expect(await fakeFs.readFile(filePath)).toBe(before);
  });

  it('matches tokens across changed spacing and line wrapping', async () => {
    const filePath = await prepareLines(
      tmpDir,
      'function f() {',
      '    const total = compute(first,',
      '        second);',
      '    return total;',
      '}',
      ''
    );

    const result = expectOk(
      await replaceInFile.handle({
        input: {
          filePath,
          oldString: 'const total = compute( first, second );',
          newString: 'const total = sum(first, second);',
        },
        channel,
        signal,
        agent,
      })
    );

    expect(result.data.data.matchKind).toBe('token');
    expect(result.data.data.startLine).toBe(2);
    expect(await fakeFs.readFile(filePath)).toBe(
      'function f() {\n    const total = sum(first, second);\n    return total;\n}\n'
    );
  });

  it('does not let a token match join separate words', async () => {
    const filePath = await prepareLines(tmpDir, 'constvalue = 1;', '');

    const error = expectError(
      await replaceInFile.handle({
        input: {
          filePath,
          oldString: 'const value = 1;',
          newString: 'X',
          // Rules out the fuzzy fallback, which would rightly accept one edit.
          replaceAll: true,
        },
        channel,
        signal,
        agent,
      })
    );

    expect(error).toContain('was not found');
  });

  it('re-indents a fuzzy replacement to the matched lines', async () => {
    const filePath = await prepareLines(
      tmpDir,
      'class A {',
      '    total(items) {',
      '        return items.reduce((acc, item) => acc + item.price, 0);',
      '    }',
      '}',
      ''
    );

    const result = expectOk(
      await replaceInFile.handle({
        input: {
          filePath,
          oldString:
            'total(items) {\n  return items.reduce((acc, item) => acc + item.cost, 0);\n}',
          newString: 'total(items) {\n  return sumPrices(items);\n}',
        },
        channel,
        signal,
        agent,
      })
    );

    expect(result.data.data.matchKind).toBe('fuzzy');
    expect(await fakeFs.readFile(filePath)).toBe(
      'class A {\n    total(items) {\n      return sumPrices(items);\n    }\n}\n'
    );
  });

  it('never fuzzy-matches a very short oldString', async () => {
    const filePath = await prepareLines(tmpDir, 'let a = 1;', '');

    const error = expectError(
      await replaceInFile.handle({
        input: { filePath, oldString: 'let a = 2;', newString: 'X' },
        channel,
        signal,
        agent,
      })
    );

    expect(error).toContain('was not found');
  });

  it('preserves content outside the match and the trailing-newline state', async () => {
    const withTrailing = await prepareLines(
      tmpDir,
      'alpha',
      'beta',
      'gamma',
      ''
    );
    const withoutTrailing = await prepareLines(
      tmpDir,
      'alpha',
      'beta',
      'gamma'
    );

    const kept = expectOk(
      await replaceInFile.handle({
        input: {
          filePath: withTrailing,
          oldString: 'beta',
          newString: 'BETA',
        },
        channel,
        signal,
        agent,
      })
    );
    expect(kept.data.data.matchKind).toBe('exact');
    expect(await fakeFs.readFile(withTrailing)).toBe('alpha\nBETA\ngamma\n');

    await replaceInFile.handle({
      input: {
        filePath: withoutTrailing,
        oldString: 'beta',
        newString: 'BETA',
      },
      channel,
      signal,
      agent,
    });
    expect(await fakeFs.readFile(withoutTrailing)).toBe('alpha\nBETA\ngamma');
  });

  it('rejects an empty oldString', async () => {
    const filePath = await prepareFixture(agent, tmpDir);

    const error = expectError(
      await replaceInFile.handle({
        input: { filePath, oldString: '', newString: 'Y' },
        channel,
        signal,
        agent,
      })
    );

    expect(error).toBe('`oldString` is empty.');
  });

  it('rejects identical oldString and newString', async () => {
    const filePath = await prepareFixture(agent, tmpDir);
    const before = await fakeFs.readFile(filePath);

    const error = expectError(
      await replaceInFile.handle({
        input: { filePath, oldString: 'line 5', newString: 'line 5' },
        channel,
        signal,
        agent,
      })
    );

    expect(error).toBe(
      '`oldString` and `newString` are identical; nothing to replace.'
    );
    expect(await fakeFs.readFile(filePath)).toBe(before);
  });

  it('reports a missing file with a friendly, path-bearing error', async () => {
    const filePath = path.join(tmpDir, 'does-not-exist.txt');

    const result = await replaceInFile.handle({
      input: { filePath, oldString: 'anything', newString: 'NEW' },
      channel,
      signal,
      agent,
    });

    const error = expectError(result);
    expect(error).toContain(filePath);
    expect(error).not.toContain('ENOENT');
  });

  it('reports a failed write with the absolute path', async () => {
    const filePath = await prepareFixture(agent, tmpDir);
    const absolutePath = path.resolve(tmpDir, filePath);

    fakeFs.writeFile.mockRejectedValueOnce(
      new Error(`EACCES: permission denied, open '${absolutePath}'`)
    );

    const error = expectError(
      await replaceInFile.handle({
        input: { filePath, oldString: 'line 5', newString: 'FIVE' },
        channel,
        signal,
        agent,
      })
    );

    expect(error).toContain(`Could not write \`${absolutePath}\``);
    expect(error).toContain('permission denied');
  });

  describe('parallel edits', () => {
    it('serializes concurrent edits to the same file without clobbering', async () => {
      const filePath = await prepareFixture(agent, tmpDir);

      // Each read captures the snapshot before it stalls, so an unlocked
      // implementation has every call read the initial content and clobber.
      fakeFs.readFile.mockImplementation(async (readPath: string) => {
        const snapshot = fakeFs.readFileSync(readPath);
        await new Promise(resolve => setTimeout(resolve, SLOW_READ_MS));
        return snapshot;
      });

      const edits = [
        { oldString: 'line 1\n', newString: 'ONE_EDITED\nONE_EXTRA\n' },
        { oldString: 'line 4', newString: 'FOUR_EDITED' },
        { oldString: 'line 7\nline 8', newString: 'SEVEN_EIGHT' },
        { oldString: 'line 10', newString: 'TEN_EDITED' },
      ];

      const results = await Promise.all(
        edits.map(async edit =>
          replaceInFile.handle({
            input: { filePath, ...edit },
            channel,
            signal,
            agent,
          })
        )
      );

      for (const result of results) {
        expectOk(result);
      }

      expect(await readLines(filePath)).toEqual([
        'ONE_EDITED',
        'ONE_EXTRA',
        'line 2',
        'line 3',
        'FOUR_EDITED',
        'line 5',
        'line 6',
        'SEVEN_EIGHT',
        'line 9',
        'TEN_EDITED',
        '',
      ]);
    });

    it('serializes relative and absolute path aliases targeting the same file', async () => {
      const fileName = 'aliased-parallel.txt';
      const absolutePath = await prepareNamedFixture(agent, tmpDir, fileName);

      const [first, second] = await Promise.all([
        replaceInFile.handle({
          input: {
            filePath: absolutePath,
            oldString: 'line 2',
            newString: 'TWO',
          },
          channel,
          signal,
          agent,
        }),
        replaceInFile.handle({
          input: {
            filePath: `./${fileName}`,
            oldString: 'line 9',
            newString: 'NINE',
          },
          channel,
          signal,
          agent,
        }),
      ]);

      expectOk(first);
      expectOk(second);

      const lines = await readLines(absolutePath);
      expect(lines[1]).toBe('TWO');
      expect(lines[8]).toBe('NINE');
    });

    it('resolves parallel edits with slightly mutated shared context via fuzzy matching', async () => {
      const filePath = await prepareLines(
        tmpDir,
        'export function processOrder(order: Order) {',
        '  const subtotal = calculateSubtotal(order.items);',
        '  const discount = calculateDiscount(order.couponCode, subtotal);',
        '  const taxAmount = calculateTax(subtotal - discount, order.region);',
        '  return subtotal - discount + taxAmount;',
        '}',
        ''
      );

      const [edit1, edit2] = await Promise.all([
        replaceInFile.handle({
          input: {
            filePath,
            oldString:
              '  const subtotal = calculateSubtotal(order.items);\n' +
              '  const discount = calculateDiscount(order.couponCode, subtotal);',
            newString:
              '  const subtotal = calculateSubtotal(order.items, true);\n' +
              '  const discount = calculateDiscount(order.couponCode, subtotal);',
          },
          channel,
          signal,
          agent,
        }),
        replaceInFile.handle({
          input: {
            filePath,
            // Stale first line: planned before `, true` was added to it.
            oldString:
              '  const subtotal = calculateSubtotal(order.items);\n' +
              '  const discount = calculateDiscount(order.couponCode, subtotal);\n' +
              '  const taxAmount = calculateTax(subtotal - discount, order.region);\n' +
              '  return subtotal - discount + taxAmount;',
            newString:
              '  const subtotal = calculateSubtotal(order.items, true);\n' +
              '  const discount = calculateDiscount(order.couponCode, subtotal);\n' +
              '  return finalizeTotal(subtotal, discount, order.region);',
          },
          channel,
          signal,
          agent,
        }),
      ]);

      // Lock order is not fixed. Whichever edit lands second either applies its
      // fuzzy fallback or finds its intent already in place and is rejected as a
      // no-op; both orders converge on the same file.
      const rejectedErrors = [edit1, edit2].flatMap(outcome =>
        outcome.ok ? [] : [outcome.error]
      );
      for (const error of rejectedErrors) {
        expect(error).toContain('leaves the file unchanged');
      }
      expect(await fakeFs.readFile(filePath)).toBe(
        'export function processOrder(order: Order) {\n' +
          '  const subtotal = calculateSubtotal(order.items, true);\n' +
          '  const discount = calculateDiscount(order.couponCode, subtotal);\n' +
          '  return finalizeTotal(subtotal, discount, order.region);\n' +
          '}\n'
      );
    });

    it('releases the file lock when an earlier parallel edit fails or aborts', async () => {
      const filePath = await prepareFixture(agent, tmpDir);
      const abortController = new AbortController();
      abortController.abort();

      const [aborted, missing, valid] = await Promise.all([
        replaceInFile.handle({
          input: { filePath, oldString: 'line 1\n', newString: 'ONE\n' },
          channel,
          signal: abortController.signal,
          agent,
        }),
        replaceInFile.handle({
          input: { filePath, oldString: 'non-existent', newString: 'NONE' },
          channel,
          signal,
          agent,
        }),
        replaceInFile.handle({
          input: { filePath, oldString: 'line 3', newString: 'THREE' },
          channel,
          signal,
          agent,
        }),
      ]);

      expect(expectError(aborted)).toContain('aborted');
      expect(expectError(missing)).toContain('was not found');
      expectOk(valid);

      const lines = await readLines(filePath);
      expect(lines[0]).toBe('line 1');
      expect(lines[2]).toBe('THREE');
    });
  });

  describe('fuzzy search budget', () => {
    it('refuses a fuzzy search over more lines than the window budget allows', async () => {
      // 250k seven-character lines cost only 49M character comparisons, well
      // inside the comparison budget, yet the per-window bookkeeping alone
      // takes over a second at that scale.
      const lines = Array.from({ length: 250_001 }, (_, i) =>
        pseudoRandomLine(i, 7)
      );
      const filePath = path.join(tmpDir, 'fuzzy-window-budget.txt');
      fakeFs.files.set(filePath, `${lines.join('\n')}\n`);
      const oldString = [
        withFirstCharacterChanged(lines[100_000] as string),
        lines[100_001],
        lines[100_002],
        lines[100_003],
      ].join('\n');
      const before = fakeFs.readFileSync(filePath);

      const error = expectError(
        await replaceInFile.handle({
          input: { filePath, oldString, newString: 'X' },
          channel,
          signal,
          agent,
        })
      );

      expect(error).toContain('was not found');
      expect(fakeFs.writeFile).not.toHaveBeenCalled();
      expect(fakeFs.readFileSync(filePath)).toBe(before);
    });

    it('refuses a fuzzy search whose comparison count exceeds the budget', async () => {
      // 204 four-hundred-character lines stay inside the window budget, so only
      // the comparison budget can stop this search (130M character comparisons).
      const lines = Array.from({ length: 204 }, (_, i) =>
        pseudoRandomLine(i, 400)
      );
      const filePath = path.join(tmpDir, 'fuzzy-comparison-budget.txt');
      fakeFs.files.set(filePath, `${lines.join('\n')}\n`);
      const oldString = [
        withFirstCharacterChanged(lines[0] as string),
        lines[1],
        lines[2],
        lines[3],
      ].join('\n');
      const before = fakeFs.readFileSync(filePath);

      const error = expectError(
        await replaceInFile.handle({
          input: { filePath, oldString, newString: 'X' },
          channel,
          signal,
          agent,
        })
      );

      expect(error).toContain('was not found');
      expect(fakeFs.writeFile).not.toHaveBeenCalled();
      expect(fakeFs.readFileSync(filePath)).toBe(before);
    });
  });

  describe('abort handling', () => {
    it('removes its abort listener once the lock settles normally', async () => {
      const filePath = await prepareFixture(agent, tmpDir);
      const controller = new AbortController();

      expectOk(
        await replaceInFile.handle({
          input: { filePath, oldString: 'line 5', newString: 'FIVE' },
          channel,
          signal: controller.signal,
          agent,
        })
      );

      expect(listenerCount(controller.signal, 'abort')).toBe(0);
    });

    it('writes nothing when the signal aborts between the read and the write', async () => {
      const filePath = await prepareFixture(agent, tmpDir);
      const before = fakeFs.readFileSync(filePath);
      const controller = new AbortController();

      // Aborts inside the read, i.e. after the lock is held and before the
      // write would start.
      fakeFs.readFile.mockImplementation((readPath: string) => {
        const content = fakeFs.readFileSync(readPath);
        controller.abort(new Error('cancelled by the user'));
        return Promise.resolve(content);
      });

      const error = expectError(
        await replaceInFile.handle({
          input: { filePath, oldString: 'line 5', newString: 'FIVE' },
          channel,
          signal: controller.signal,
          agent,
        })
      );

      expect(error).toContain('aborted');
      expect(error).toContain('nothing was written');
      expect(fakeFs.writeFile).not.toHaveBeenCalled();
      expect(fakeFs.readFileSync(filePath)).toBe(before);
    });

    it('classifies an abort while queued for the lock as an abort', async () => {
      const filePath = await prepareFixture(agent, tmpDir);
      const controller = new AbortController();
      controller.abort(new Error('cancelled by the user'));

      const error = expectError(
        await replaceInFile.handle({
          input: { filePath, oldString: 'line 5', newString: 'FIVE' },
          channel,
          signal: controller.signal,
          agent,
        })
      );

      expect(error).toContain('aborted');
      expect(fakeFs.writeFile).not.toHaveBeenCalled();
      expect(fakeFs.readFileSync(filePath)).toBe(FIXTURE_CONTENT);
    });

    it('rethrows a genuine failure even when the signal aborted meanwhile', async () => {
      const filePath = await prepareFixture(agent, tmpDir);
      const controller = new AbortController();
      const failure = new Error('EACCES: permission denied, getattr');

      // Fault injection: the signal is already aborted when a real error
      // unwinds the locked section, which is what flag-based classification
      // reports as an abort.
      fakeFs.readFile.mockImplementation((readPath: string) => {
        const content = fakeFs.readFileSync(readPath);
        controller.abort(new Error('cancelled by the user'));
        return Promise.resolve(content);
      });
      vi.spyOn(stringUtils, 'detectLineEnding').mockImplementation(() => {
        throw failure;
      });

      await expect(
        replaceInFile.handle({
          input: { filePath, oldString: 'line 5', newString: 'FIVE' },
          channel,
          signal: controller.signal,
          agent,
        })
      ).rejects.toBe(failure);
    });
  });

  describe('rendering', () => {
    const sampleInput = {
      filePath: '/tmp/project/src/example.ts',
      oldString: 'line 5',
      newString: 'REPLACED',
    };

    it('shows the old text, an ellipsis, and the new text', () => {
      expect(replaceInFile.formatArguments(sampleInput)).toMatchSnapshot();
      expect(
        replaceInFile.inputToString({ input: sampleInput, channel, agent })
      ).toMatchSnapshot();
    });

    it('formats long arguments by showing only their tail', () => {
      const longText = Array.from(
        { length: 8 },
        (_, i) => `line ${i + 1}`
      ).join('\n');

      expect(
        replaceInFile.formatArguments({
          ...sampleInput,
          oldString: longText,
          newString: longText,
        })
      ).toMatchSnapshot();
    });

    it('attaches the diff as a part and renders it beside the headline', async () => {
      await withoutFormatting(async () => {
        const filePath = await prepareNamedFixture(
          agent,
          tmpDir,
          'render-diff.txt'
        );

        const result = expectOk(
          await replaceInFile.handle({
            input: {
              filePath,
              oldString: 'line 5',
              newString: 'REPLACED',
            },
            channel,
            signal,
            agent,
          })
        );

        const report = replaceInFile.outputToString({
          output: result.data.data,
          channel,
          context: result.data.context!,
          agent,
        });
        expect(report).toBe('Edited `render-diff.txt`');

        const parts = replaceInFile.outputToParts!({
          output: result.data.data,
          channel,
          context: result.data.context!,
          agent,
        });
        const diffPart = parts?.find(
          (part): part is DiffMessagePart => part.type === MessagePartType.DIFF
        );
        expect(diffPart?.type).toBe(MessagePartType.DIFF);
        expect(diffPart?.rows.length).toBeGreaterThan(0);
        expect(renderMessageLines(report, parts, 120)).toMatchSnapshot();
      });
    });

    it('notes when the whitespace-lenient fallback was used', async () => {
      await withoutFormatting(async () => {
        // Tab-indented on disk so only the whole-line fallback can apply; the
        // stable file name keeps the output snapshot from churning.
        const filePath = path.join(tmpDir, 'render-whitespace.txt');
        fakeFs.files.set(filePath, 'function f() {\n\treturn 1;\n}\n');

        const result = expectOk(
          await replaceInFile.handle({
            input: {
              filePath,
              oldString: '  return 1;',
              newString: '  return 2;',
            },
            channel,
            signal,
            agent,
          })
        );

        const report = replaceInFile.outputToString({
          output: result.data.data,
          channel,
          context: result.data.context!,
          agent,
        });
        expect(report).toContain(
          'Matched ignoring per-line indentation; whole lines were replaced and re-indented.'
        );
        expect(report).not.toContain('```');

        const parts = replaceInFile.outputToParts!({
          output: result.data.data,
          channel,
          context: result.data.context!,
          agent,
        });
        expect(renderMessageLines(report, parts, 120)).toMatchSnapshot();
      });
    });
  });
});

import { numberedFile } from '@__testutils__/numbered-text';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as path from 'node:path';
import { NotifierChannel } from '../../../../events/notifier';
import { createAgent } from '@__testutils__/agent-fixtures';
import { type Agent } from '../../../agent';
import { type AgentBase } from '../../../../agent/agent-base';
import type { ToolChannelParams } from '../../tool-definition';
import { readFile } from './read-file';
import type { Result, SuccessResult } from '../../../../../lib/result';
import { renderMessageLines } from '../../../../../rendering/terminal-markdown-renderer/markdown-renderer';
import {
  MessagePartType,
  type DiffMessagePart,
} from '../../../../types/messages';
import { replaceInFile } from './replace-in-file';
import { fakeFs, resetFakeFs } from '@__testutils__/fake-fs';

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

const channel = new NotifierChannel<ToolChannelParams>('test', () => {});
const signal = new AbortController().signal;

/**
 * Ten numbered lines, terminated by a newline — the shape every fixture in
 * this family starts from.
 */
const FIXTURE_CONTENT = numberedFile(10);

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

    it('notes when the whitespace-lenient fallback was used', async () => {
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

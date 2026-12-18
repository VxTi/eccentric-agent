import { hasArrayLengthAtLeast } from '@vxti/typed';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NotifierChannel } from '../../../events';
import { type ToolChannelParams } from '../../tool-definition';
import { type AgentBase } from '../../../agent-base';
import { parseNumberedLines } from '@eccentric-agent/utils/__testutils__/numbered-text';
import { createAgent } from '../../../__testutils__';
import {
  fakeFs,
  resetFakeFs,
} from '@eccentric-agent/utils/__testutils__/fake-fs';
import { readFile } from './read-file';
import { replaceInFile } from './replace-in-file';

const FIXTURE_LINES = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`);

vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const { fakeNodeFsModule } =
    await import('@eccentric-agent/utils/__testutils__/fake-fs');
  return fakeNodeFsModule(actual);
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

const fixtureDir = '/read-file-test';
const filePath = `${fixtureDir}/fixture.txt`;
const dirPath = `${fixtureDir}/nested`;
const agent: AgentBase = createAgent(fixtureDir);

beforeEach(() => {
  resetFakeFs();
  fakeFs.files.set(filePath, `${FIXTURE_LINES.join('\n')}\n`);
});

describe('read_file', () => {
  it('labels every line of a full read with its real 1-based position', async () => {
    const result = await readFile.handle({
      input: { filePath },
      channel,
      signal,
      agent,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const parsed = parseNumberedLines(result.data.data.content);
    // A trailing newline terminates the last line; it opens no phantom row of
    // its own, so the numbering matches the editor and the excerpt blocks.
    expect(parsed).toEqual(FIXTURE_LINES.map((line, i) => [i + 1, line]));
  });

  it('labels a partial read (fromLineNumber + lineCount) with real line numbers', async () => {
    const result = await readFile.handle({
      input: { filePath, selection: { fromLineNumber: 4, lineCount: 3 } },
      channel,
      signal,
      agent,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const parsed = parseNumberedLines(result.data.data.content);
    expect(parsed).toEqual([
      [4, 'line 4'],
      [5, 'line 5'],
      [6, 'line 6'],
    ]);
  });

  it('labels a partial read (fromLineNumber only) with real line numbers', async () => {
    const result = await readFile.handle({
      input: { filePath, selection: { fromLineNumber: 8 } },
      channel,
      signal,
      agent,
    });

    expect(result.ok).toBe(true);
    const parsed = parseNumberedLines(result.data!.data.content);
    expect(parsed).toEqual([
      [8, 'line 8'],
      [9, 'line 9'],
      [10, 'line 10'],
    ]);
  });

  it('clamps a selection whose end runs past the last line to the end of the file', async () => {
    const result = await readFile.handle({
      input: { filePath, selection: { fromLineNumber: 9, lineCount: 5 } },
      channel,
      signal,
      agent,
    });

    expect(result.ok).toBe(true);
    const parsed = parseNumberedLines(result.data!.data.content);
    expect(parsed).toEqual([
      [9, 'line 9'],
      [10, 'line 10'],
    ]);
  });

  it('rejects a selection starting past the last line', async () => {
    const result = await readFile.handle({
      input: { filePath, selection: { fromLineNumber: 11, lineCount: 1 } },
      channel,
      signal,
      agent,
    });

    expect(result.ok).toBe(false);
  });

  it('rejects a selection with a non-positive line count', async () => {
    const result = await readFile.handle({
      input: { filePath, selection: { fromLineNumber: 1, lineCount: 0 } },
      channel,
      signal,
      agent,
    });

    expect(result.ok).toBe(false);
  });

  it('reads an empty file as zero lines and rejects any selection on it', async () => {
    fakeFs.files.set(filePath, '');

    const empty = await readFile.handle({
      input: { filePath },
      channel,
      signal,
      agent,
    });
    expect(empty.ok).toBe(true);
    expect(empty.data!.data.content).toBe('');

    const selected = await readFile.handle({
      input: { filePath, selection: { fromLineNumber: 1 } },
      channel,
      signal,
      agent,
    });
    expect(selected.ok).toBe(false);
  });

  it('round-trips into replace_in_file without duplicating lines', async () => {
    // Reproduces the reported bug: a partial read whose labels disagree with
    // real line positions makes replace_in_file edit the line above the one
    // the model saw, leaving the original line duplicated below the edit.
    const readResult = await readFile.handle({
      input: { filePath, selection: { fromLineNumber: 4, lineCount: 3 } },
      channel,
      signal,
      agent,
    });
    if (!readResult.ok) throw new Error('read_file failed');

    const lineNrs = parseNumberedLines(readResult.data.data.content);
    expect.assert(hasArrayLengthAtLeast(lineNrs, 2));
    const [labeledLine, seenContent] = lineNrs[0];
    const [, nextContent] = lineNrs[1];
    expect(labeledLine).toBe(4);
    // The seen content alone may be ambiguous in the full file, so the edit
    // carries the following line the model also saw — a verbatim copy of the
    // partial read, exactly as the spec requires.
    const replaceResult = await replaceInFile.handle({
      input: {
        filePath,
        oldString: `${seenContent}\n${nextContent}`,
        newString: `REPLACED\n${nextContent}`,
      },
      channel,
      signal,
      agent,
    });
    expect(replaceResult.ok).toBe(true);
    if (!replaceResult.ok) return;
    // The exact match pins the edit to the seen content itself.
    expect(replaceResult.data.data.startLine).toBe(labeledLine);
    expect(replaceResult.data.data.matchKind).toBe('exact');

    const updated = await fakeFs.readFile(filePath);
    const updatedLines = updated.split('\n');

    expect(seenContent).toBe('line 4');
    expect(updatedLines).toEqual([
      'line 1',
      'line 2',
      'line 3',
      'REPLACED',
      'line 5',
      'line 6',
      'line 7',
      'line 8',
      'line 9',
      'line 10',
      '',
    ]);
    expect(updatedLines.filter(line => line === 'line 4')).toHaveLength(0);
    expect(updatedLines.filter(line => line === 'REPLACED')).toHaveLength(1);
  });

  it('lists directory entries instead of file content when the path is a directory', async () => {
    fakeFs.directories.add(dirPath);
    fakeFs.files.set(`${dirPath}/b.txt`, 'b');
    fakeFs.files.set(`${dirPath}/a.txt`, 'a');
    fakeFs.directories.add(`${dirPath}/sub`);

    const result = await readFile.handle({
      input: { filePath: dirPath },
      channel,
      signal,
      agent,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.data.content).toBe('a.txt\nb.txt\nsub/');
  });

  it('rejects a directory read that carries a selection', async () => {
    fakeFs.directories.add(dirPath);
    fakeFs.files.set(`${dirPath}/a.txt`, 'a');

    const result = await readFile.handle({
      input: {
        filePath: dirPath,
        selection: { fromLineNumber: 1 },
      },
      channel,
      signal,
      agent,
    });

    expect(result.ok).toBe(false);
  });
});

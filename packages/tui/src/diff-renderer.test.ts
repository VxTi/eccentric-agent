import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withoutFormatting } from './__testutils__/rendering-fixtures';
import {
  type DiffMessagePart,
  MessagePartType,
  generateSideBySideDiff,
  lineCount,
  type SideBySideDiff,
  type Result,
  type SuccessResult,
  type ToolCallMessage,
} from '@eccentric-agent/utils';
import { DIFF_SEPARATOR, DiffRenderer } from './diff-renderer';
import { buildGithubDarkTheme } from './terminal-markdown-renderer/code-highlight-theme';
import { toUnixLineEndings } from '@eccentric-agent/utils';
import {
  NotifierChannel,
  readFile,
  replaceInFile,
  type Agent,
} from '@eccentric-agent/core';
import { mockSession, createAgent } from '@eccentric-agent/core/__testutils__';
import {
  mockFs,
  resetMockFs,
} from '@eccentric-agent/utils/__testutils__/mock-fs';
import { numberedFile } from '@eccentric-agent/utils/__testutils__/numbered-text';
import { renderMessageLines } from './terminal-markdown-renderer/markdown-renderer';
import chalk, { type ChalkInstance } from 'chalk';
import * as path from 'node:path';

vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const { mockNodeFsModule } =
    await import('@eccentric-agent/utils/__testutils__/mock-fs');
  return mockNodeFsModule(actual);
});

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const { mockNodeFsPromisesModule } =
    await import('@eccentric-agent/utils/__testutils__/mock-fs');
  return mockNodeFsPromisesModule(actual);
});

vi.mock('fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('fs/promises')>();
  const { mockNodeFsPromisesModule } =
    await import('@eccentric-agent/utils/__testutils__/mock-fs');
  return mockNodeFsPromisesModule(actual);
});

const WIDTH = 80;

const LONG_REMOVED = 'b'.repeat(60);
const LONG_ADDED = 'c'.repeat(60);

const part = (
  previous: string,
  current: string,
  rows: SideBySideDiff[] = generateSideBySideDiff(previous, current),
  language?: string
): DiffMessagePart => ({
  type: MessagePartType.DIFF,
  path: 'src/file.ts',
  rows,
  lineCounts: { previous: lineCount(previous), current: lineCount(current) },
  language,
});

describe('DiffRenderer', () => {
  let renderer: DiffRenderer;

  const rowsOf = (rendered: string): string[] =>
    rendered.split('\n').filter(line => line.trim().length > 0);

  beforeEach(() => {
    renderer = new DiffRenderer({});
  });

  describe('renderDiff', () => {
    it('should render a side-by-side diff correctly', async () => {
      await withoutFormatting(() => {
        const rendered = renderer.renderDiff(
          part('line 1\nline 2\nline 3', 'line 1\nline A\nline 3\nline 4'),
          WIDTH
        );
        expect(rendered).toMatchSnapshot();
      });
    });

    it('renders an additions-only diff as a two-column grid with additions on the right', async () => {
      await withoutFormatting(() => {
        const rendered = renderer.renderDiff(
          part('line 1\nline 2', 'line 1\nline 2\nline 3\nline 4'),
          WIDTH
        );

        for (const row of rowsOf(rendered)) {
          expect(row).toContain(DIFF_SEPARATOR);
        }

        const addedRow = rowsOf(rendered).find(row => row.includes('+ line 3'));
        expect(addedRow).toBeDefined();
        const [oldHalf, newHalf] = addedRow!.split(DIFF_SEPARATOR);
        expect(newHalf).toContain('+ line 3');
        expect(oldHalf!.trim()).toBe('');
      });
    });

    it('renders a removals-only diff as a two-column grid with removals on the left', async () => {
      await withoutFormatting(() => {
        const rendered = renderer.renderDiff(
          part('line 1\nline 2\nline 3\nline 4', 'line 1\nline 2'),
          WIDTH
        );

        for (const row of rowsOf(rendered)) {
          expect(row).toContain(DIFF_SEPARATOR);
        }

        const removedRow = rowsOf(rendered).find(row =>
          row.includes('- line 3')
        );
        expect(removedRow).toBeDefined();
        const [oldHalf, newHalf] = removedRow!.split(DIFF_SEPARATOR);
        expect(oldHalf).toContain('- line 3');
        expect(newHalf!.trim()).toBe('');
      });
    });

    it('renders a created file as a single full-width column', async () => {
      await withoutFormatting(() => {
        const longLine = 'a'.repeat(60);
        const rendered = renderer.renderDiff(
          part('', `line 1\n${longLine}\nline 3`),
          WIDTH
        );

        for (const row of rowsOf(rendered)) {
          expect(row).not.toContain(DIFF_SEPARATOR);
          expect(row).toContain('+');
        }

        expect(rendered).toContain(`+ ${longLine}`);
      });
    });

    it('renders a deleted file as a single full-width column', async () => {
      await withoutFormatting(() => {
        const longLine = 'b'.repeat(60);
        const rendered = renderer.renderDiff(
          part(`line 1\n${longLine}\nline 3`, ''),
          WIDTH
        );

        for (const row of rowsOf(rendered)) {
          expect(row).not.toContain(DIFF_SEPARATOR);
          expect(row).toContain('-');
        }

        expect(rendered).toContain(`- ${longLine}`);
      });
    });

    it('collapses the unchanged majority of a long file', async () => {
      await withoutFormatting(() => {
        const previous = Array.from({ length: 200 }, (_, i) => `line ${i + 1}`);
        const oldContent = `${previous.join('\n')}\n`;
        const currentContent = oldContent.replace(
          'line 100',
          'line ONE HUNDRED'
        );

        const rows = rowsOf(
          renderer.renderDiff(part(oldContent, currentContent), WIDTH)
        );

        expect(rows).toHaveLength(7);
        expect(rows.join('\n')).toContain('line ONE HUNDRED');
        expect(rows.join('\n')).not.toContain('line 50');
        expect(rows.join('\n')).not.toContain('line 200');
      });
    });

    it('uses the pre-computed rows instead of re-deriving them', async () => {
      await withoutFormatting(() => {
        const collapsedRows: SideBySideDiff[] = [
          [
            { value: '', collapsed: true },
            { value: '', collapsed: true },
          ],
        ];

        const rows = rowsOf(
          renderer.renderDiff(part('old\n', 'new\n', collapsedRows), WIDTH)
        );

        expect(rows).toHaveLength(1);
        expect(rows[0]).toContain('—');
      });
    });

    it('renders CRLF content without carrying carriage returns into the grid', async () => {
      await withoutFormatting(() => {
        // The emitting tool normalizes CRLF before the diff ever reaches the
        // renderer, so the renderer only ever sees Unix line endings here.
        const rendered = renderer.renderDiff(
          part(
            toUnixLineEndings('one\r\ntwo\r\nthree\r\n'),
            toUnixLineEndings('one\r\nTWO!\r\nthree\r\n')
          ),
          WIDTH
        );

        expect(rendered).not.toContain('\r');
        expect(rendered).toContain('TWO!');
      });
    });
  });

  describe('line wrapping', () => {
    it('wraps long lines on both sides instead of ellipsizing', async () => {
      await withoutFormatting(() => {
        const rendered = renderer.renderDiff(
          part(LONG_REMOVED, LONG_ADDED),
          WIDTH
        );
        const rows = rowsOf(rendered);

        expect(rendered).not.toContain('...');
        expect(rows[0]).toContain('b'.repeat(30));
        expect(rows[0]).toContain('c'.repeat(30));
        expect(rows[1]).toContain('b'.repeat(20));
        expect(rows[1]).toContain('c'.repeat(20));
        expect(rows[1]).toContain(DIFF_SEPARATOR);

        for (const row of rows) {
          expect(row.length).toBeLessThanOrEqual(WIDTH);
        }
      });
    });

    it('renders the line number only on the first physical row of a wrap', async () => {
      await withoutFormatting(() => {
        const rendered = renderer.renderDiff(
          part(LONG_REMOVED, LONG_ADDED),
          WIDTH
        );
        const [first, continuation] = rowsOf(rendered);

        expect(first!.startsWith('1 -')).toBe(true);
        expect(continuation!.startsWith('    ')).toBe(true);
        expect(continuation!.trimStart().startsWith('b')).toBe(true);
      });
    });

    it('wraps long lines in a single-sided diff', async () => {
      await withoutFormatting(() => {
        const longLine = 'c'.repeat(100);
        const rendered = renderer.renderDiff(part('', longLine), WIDTH);
        const rows = rowsOf(rendered);

        expect(rendered).not.toContain('...');
        expect(rows).toHaveLength(2);
        expect(rows[0]).toContain('c'.repeat(30));
        expect(rows[1]).toContain('c'.repeat(20));
        expect(rows[1]!.startsWith('  ')).toBe(true);
      });
    });
  });

  describe('diff colors', () => {
    let removedText: ChalkInstance;
    let addedText: ChalkInstance;
    let removedBackground: ChalkInstance;
    let addedBackground: ChalkInstance;
    const originalLevel = chalk.level;

    beforeEach(() => {
      // Chalk builders capture the support level at creation, so the probes
      // must be built after the level is forced to true color.
      chalk.level = 3;
      removedText = chalk.rgb(248, 81, 73);
      addedText = chalk.rgb(63, 185, 80);
      removedBackground = chalk.bgRgb(55, 28, 33);
      addedBackground = chalk.bgRgb(24, 50, 37);
    });

    afterEach(() => {
      chalk.level = originalLevel;
    });

    // Chalk v5 builders have no `.open`; the opening sequence is recovered by
    // probing the style.
    const openingOf = (style: ChalkInstance): string =>
      style('\u0001').split('\u0001')[0] ?? '';

    const render = (
      previous: string,
      current: string,
      language?: string
    ): string =>
      new DiffRenderer({
        codeHighlighting: { theme: buildGithubDarkTheme() },
      }).renderDiff(part(previous, current, undefined, language), WIDTH);

    it('paints changed rows red and green', () => {
      const rows = rowsOf(render('shared\nold line\n', 'shared\nnew line\n'));
      const changedRow = rows.find(row => row.includes('+ new line'));

      expect(changedRow).toContain(openingOf(removedBackground));
      expect(changedRow).toContain(openingOf(removedText));
      expect(changedRow).toContain(openingOf(addedBackground));
      expect(changedRow).toContain(openingOf(addedText));
    });

    it('leaves unchanged rows unpainted', () => {
      const rows = rowsOf(render('shared\nold line\n', 'shared\nnew line\n'));
      const sharedRow = rows.find(row => row.includes('shared'));

      expect(sharedRow).not.toContain(openingOf(removedBackground));
      expect(sharedRow).not.toContain(openingOf(addedBackground));
    });

    it('keeps syntax colors and recolors plain text for ts content', () => {
      const rows = rowsOf(
        render('shared\nconst a = 1;\n', 'shared\nconst a = 2;\n', 'ts')
      );
      const changedRow = rows.find(row => row.includes('+ '));

      expect(changedRow).toContain(chalk.rgb(255, 123, 114)('const'));
      expect(changedRow).toContain(chalk.rgb(121, 192, 255)('2'));
      expect(changedRow).toContain(openingOf(addedText));
      expect(changedRow).toContain(openingOf(removedText));
    });

    it('carries the row tint onto wrapped continuation rows', () => {
      const rows = rowsOf(render(LONG_REMOVED, LONG_ADDED));
      const continuation = rows[1]!;

      expect(continuation).toContain(openingOf(removedBackground));
      expect(continuation).toContain(openingOf(removedText));
      expect(continuation).toContain(openingOf(addedBackground));
      expect(continuation).toContain(openingOf(addedText));
    });
  });

  describe('replace_in_file output rendering', () => {
    type ToolChannelParams = Omit<
      ToolCallMessage,
      'id' | 'type' | 'toolCallId'
    >;

    const channel = new NotifierChannel<ToolChannelParams>(
      'test',
      mockSession({ sessionId: 'test-session' }),
      () => {}
    );
    const signal = new AbortController().signal;
    const tmpDir = '/replace-in-file-test';
    const agent: Agent = createAgent(tmpDir);

    /** Ten numbered lines, terminated by a newline — the fixture shape. */
    const FIXTURE_CONTENT = numberedFile(10);

    beforeEach(() => {
      resetMockFs();
      vi.restoreAllMocks();
    });

    function expectOk<T, E = string>(result: Result<T, E>): SuccessResult<T> {
      expect.assert(result.ok);
      return result;
    }

    /**
     * Same as the core tool test's helper of the same name: a stable file
     * name, so `basename(filePath)` in the rendered snapshot does not churn
     * when other fixtures are added, with a read first so the tool's file
     * cache is warm.
     */
    async function prepareNamedFixture(
      directoryPath: string,
      fileName: string
    ): Promise<string> {
      const filePath = path.join(directoryPath, fileName);
      mockFs.files.set(filePath, FIXTURE_CONTENT);
      expectOk(
        await readFile.handle({ input: { filePath }, channel, signal, agent })
      );
      return filePath;
    }

    it('attaches the diff as a part and renders it beside the headline', async () => {
      await withoutFormatting(async () => {
        const filePath = await prepareNamedFixture(tmpDir, 'render-diff.txt');

        const result = expectOk(
          await replaceInFile.handle({
            input: { filePath, oldString: 'line 5', newString: 'REPLACED' },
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
        // stable file name keeps the rendered snapshot from churning.
        const filePath = path.join(tmpDir, 'render-whitespace.txt');
        mockFs.files.set(filePath, 'function f() {\n\treturn 1;\n}\n');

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

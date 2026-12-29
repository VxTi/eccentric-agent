'use strict';

import { isNonEmptyArray, isNonEmptyString, isNotNil } from '@vxti/typed';
import chalk, { type ChalkInstance } from 'chalk';
import {
  type HighlightOptions,
  highlight as highlightCli,
} from 'cli-highlight';
import ansiRegex from 'ansi-regex';
import {
  type DiffMessagePart,
  type DiffLine,
  type SideBySideDiff,
  type Optional,
  wrapOptional,
} from '@eccentric-agent/utils';
import { githubDark } from './terminal-markdown-renderer/code-highlight-theme';

const DEFAULT_LANG = 'plaintext';
const DIFF_MIN_COL_WIDTH = 10;

const ANSI_REGEXP = ansiRegex();
const ESC = '\u001b';
const ANSI_RESET = `${ESC}[0m`;
// Captures SGR sequences so `split` retains them as alternate array entries.
const ANSI_FRAGMENT_RE = new RegExp(`(${ESC}\\[[0-9;]*m)`);

/** Whole-side highlight results kept per `DiffRenderer` instance. */
const MAX_HIGHLIGHT_CACHE_ENTRIES = 16;

/** Characters a two-sided row spends on everything that is not cell content. */
const DIFF_COLUMN_OVERHEAD = 5; // '<num> <cell> | <num> <cell>'

/** Characters a one-sided row spends on everything that is not cell content. */
const DIFF_SINGLE_COLUMN_OVERHEAD = 1; // '<num> <cell>'

/** Width budget shared by every row of one rendered diff. */
interface DiffRowLayout {
  numberWidth: number;
  colWidth: number;
}

/** The two halves one side-by-side row aligns. */
interface SideBySideRowParams {
  left: DiffLine;
  right: DiffLine;
  oldText: string;
  newText: string;
}

/** The one half a single-column diff renders. */
type DiffSide = 'previous' | 'current';

const DIFF_REMOVED_MARKER = '- ';
const DIFF_ADDED_MARKER = '+ ';
const DIFF_NEUTRAL_MARKER = '  ';

export const DIFF_ELLISION = '—';
export const DIFF_SEPARATOR = '│';

/** One changed diff row's color pair: its background and its plain text. */
interface DiffTint {
  background: ChalkInstance;
  text: ChalkInstance;
}

// Chalk downsamples colors to its current support level, so the styles must
// be built at render time, not once at module load.
const diffRemovedTint = (): DiffTint => ({
  background: chalk.bgRgb(55, 28, 33),
  text: chalk.rgb(248, 81, 73),
});

const diffAddedTint = (): DiffTint => ({
  background: chalk.bgRgb(24, 50, 37),
  text: chalk.rgb(63, 185, 80),
});

const DIFF_PROBE = '\u0001';

/**
 * The only side a diff's rows carry line numbers on, or undefined when both
 * (or neither) do — the two-column layout's territory. A diff numbering only
 * its current side is a created file; only its previous side, a deleted one.
 */
function pickSingleSide(rows: SideBySideDiff[]): Optional<DiffSide> {
  return wrapOptional(() => {
    const hasPrevious = rows.some(([left]) =>
      isNotNil(left.lineNumberOriginal)
    );
    const hasCurrent = rows.some(([, right]) =>
      isNotNil(right.lineNumberModified)
    );

    if (hasPrevious === hasCurrent) return;
    return hasPrevious ? 'previous' : 'current';
  });
}

const UNSTYLED = (text: string): string => text;

/**
 * The escape sequence `style` opens with, extracted by probing it — it is not
 * a constant across chalk support levels. Empty when `style` is a no-op.
 */
function openingOf(style: (text: string) => string): string {
  const probe = style(DIFF_PROBE);
  const cut = probe.indexOf(DIFF_PROBE);
  return cut === -1 ? '' : probe.slice(0, cut);
}

interface DiffRendererOptions {
  codeHighlighting?: HighlightOptions;
}

/**
 * Lays out a {@link DiffMessagePart} as an ANSI side-by-side grid of two
 * aligned columns: removals on the left, additions on the right, one half
 * blank when a change touched only one side.
 *
 * `language` is the language of the *content*, not of the diff itself; it is
 * what the columns are highlighted as.
 */
export class DiffRenderer {
  private readonly codeHighlighting: HighlightOptions | undefined;
  /** Whole-side highlight results, reused across re-parses (terminal resizes,
   *  component remounts). Bounded: the newest entries matter most. */
  private readonly highlightCache = new Map<string, string[]>();

  public constructor(options: DiffRendererOptions = {}) {
    this.codeHighlighting = options.codeHighlighting;
  }

  /**
   * `width` is the column count the grid may occupy, taken per call: the
   * renderer holds no layout state, so one component's diff cannot be laid out
   * against another's width.
   */
  public renderDiff(part: DiffMessagePart, width: number): string {
    const { language = DEFAULT_LANG, lineCounts } = part;
    // Rows always come pre-computed from the emitting tool; an empty list
    // means no changes, so nothing is rendered.
    const rows = part.rows;
    if (!isNonEmptyArray(rows)) return '';

    const availableWidth = width;

    const numberWidth = String(
      Math.max(lineCounts.previous, lineCounts.current)
    ).length;

    const side = pickSingleSide(rows);
    if (side.hasValue()) {
      return this.renderSingleSideDiff(rows, side.value(), language, {
        numberWidth,
        // A side-only diff has one cell per row, so it takes the width the
        // two-column layout would split in half.
        colWidth: Math.max(
          DIFF_MIN_COL_WIDTH,
          availableWidth - numberWidth - DIFF_SINGLE_COLUMN_OVERHEAD
        ),
      });
    }

    // Floor the cell width so a narrow terminal stays legible instead of
    // collapsing to nothing. The non-cell cost per row is numberWidth plus
    // the separators: two cells joined by ' | '.
    const layout: DiffRowLayout = {
      numberWidth,
      colWidth: Math.max(
        DIFF_MIN_COL_WIDTH,
        Math.floor(
          (availableWidth - 2 * numberWidth - DIFF_COLUMN_OVERHEAD) / 2
        )
      ),
    };

    // Highlight each side as a single block of the visible rows joined, then
    // index it by row occurrence. Highlighting per line loses the state of any
    // token that spans a line break (block comment, template literal,
    // multi-line literal), which is most of what a diff of real code contains;
    // the visible rows are still one block, so tokens spanning consecutive
    // visible lines keep their state. Collapsed gaps carry no content, so
    // token state does not carry across a gap. Results are cached per side
    // string: re-parses (terminal resize, remount) re-layout but must not
    // re-highlight.
    const leftSource = rows
      .flatMap(([left]) =>
        isNotNil(left.lineNumberOriginal) ? [left.value] : []
      )
      .join('\n');
    const rightSource = rows
      .flatMap(([, right]) =>
        isNotNil(right.lineNumberModified) ? [right.value] : []
      )
      .join('\n');
    const oldLines = this.highlightDiffSideCached(leftSource, language);
    const newLines = this.highlightDiffSideCached(rightSource, language);

    let leftLine = 0;
    let rightLine = 0;
    const lines = rows.flatMap(([left, right]) => {
      if (left.collapsed || right.collapsed) {
        return [this.collapsedRow(layout)];
      }

      const oldText = isNotNil(left.lineNumberOriginal)
        ? (oldLines[leftLine++] ?? '')
        : '';
      const newText = isNotNil(right.lineNumberModified)
        ? (newLines[rightLine++] ?? '')
        : '';

      return this.sideBySideDiffRow(
        { left, right, oldText, newText },
        layout
      ).map(row => this.finishDiffRow(row));
    });

    return lines.join('\n');
  }

  /**
   * Renders a diff whose rows only ever carry one numbered side — a created
   * file (additions only) or a deleted file (removals only) — as a single
   * full-width column instead of a two-column grid with an empty half.
   */
  private renderSingleSideDiff(
    rows: SideBySideDiff[],
    side: DiffSide,
    language: string,
    layout: DiffRowLayout
  ): string {
    const isCurrent = side === 'current';
    const sideLineOf = (row: SideBySideDiff): DiffLine =>
      isCurrent ? row[1] : row[0];
    const lineNumberOf = (line: DiffLine): number | undefined =>
      isCurrent ? line.lineNumberModified : line.lineNumberOriginal;

    // Same per-occurrence highlighting contract as the two-column path: one
    // block over the numbered lines, indexed in row order.
    const source = rows
      .flatMap(row =>
        isNotNil(lineNumberOf(sideLineOf(row))) ? [sideLineOf(row).value] : []
      )
      .join('\n');
    const highlighted = this.highlightDiffSideCached(source, language);

    let lineIndex = 0;
    const lines = rows.flatMap(row => {
      const line = sideLineOf(row);

      if (line.collapsed) return [this.collapsedColumnRow(layout)];

      const text = isNotNil(lineNumberOf(line))
        ? (highlighted[lineIndex++] ?? '')
        : '';

      return this.diffCellSegments(text, line, layout.colWidth).map(
        (cell, index) => {
          const number = index === 0 ? lineNumberOf(line) : undefined;
          return this.finishDiffRow(
            [this.diffNumber(number, layout.numberWidth), cell].join(' ')
          );
        }
      );
    });

    return lines.join('\n');
  }

  /** Full-width counterpart of {@link collapsedRow} for one-sided diffs. */
  private collapsedColumnRow(layout: DiffRowLayout): string {
    const blank = ' '.repeat(layout.numberWidth);
    const rule = chalk.gray.dim.strikethrough(
      DIFF_ELLISION.repeat(layout.colWidth)
    );
    return `${blank} ${rule}`;
  }

  private textLength(input: string): number {
    return input.replace(ANSI_REGEXP, '').length;
  }

  private get isFormattingEnabled(): boolean {
    return chalk.level > 0;
  }

  private diffNumber(lineNumber: number | undefined, width: number): string {
    if (!isNotNil(lineNumber)) return ' '.repeat(width);
    return chalk.dim(String(lineNumber).padStart(width, ' '));
  }

  private markerOf(line: DiffLine): string {
    if (line.removed) return DIFF_REMOVED_MARKER;
    if (line.added) return DIFF_ADDED_MARKER;
    return DIFF_NEUTRAL_MARKER;
  }

  private tintOf(line: DiffLine): Optional<DiffTint> {
    return wrapOptional(() => {
      if (line.removed) return diffRemovedTint();
      if (line.added) return diffAddedTint();
      return undefined;
    });
  }

  /**
   * Builds the physical cell lines for one diff line: the first carries the
   * change marker, every wrapped continuation a blank one. Wrapped after
   * highlighting — the escape sequences are zero-width, so wrapping is the
   * only step that both preserves color and fills the column.
   */
  private diffCellSegments(
    source: string,
    line: DiffLine,
    width: number
  ): string[] {
    const marker = this.markerOf(line);
    const tint = this.tintOf(line);

    return this.wrapAnsi(source, width - marker.length).map(
      (segment, index) => {
        const content = (index === 0 ? marker : DIFF_NEUTRAL_MARKER) + segment;
        const cell = this.padRight(
          tint.hasValue() ? this.tint(tint.value(), content) : content,
          width
        );
        return tint.hasValue() ? tint.value().background(cell) : cell;
      }
    );
  }

  /**
   * Recolors the parts of a changed row the code theme leaves plain, so the
   * row reads red/green while token colors (strings, keywords, …) survive.
   * Text the theme produced no escapes for at all takes the tint whole.
   */
  private tint(tint: DiffTint, text: string): string {
    if (!this.isFormattingEnabled) return text;
    const plainOpening = this.plainTextOpening();
    if (plainOpening !== '' && text.includes(plainOpening)) {
      return text.split(plainOpening).join(openingOf(tint.text));
    }
    if (!text.includes(ESC)) return tint.text(text);
    return text;
  }

  /** The style the configured code theme paints un-tokenized text with. */
  private plainTextOpening(): string {
    const defaultStyle =
      this.codeHighlighting?.theme?.default ?? githubDark.default ?? UNSTYLED;
    return openingOf(defaultStyle);
  }

  private collapsedRow(layout: DiffRowLayout): string {
    const blank = ' '.repeat(layout.numberWidth);
    const rule = chalk.gray.dim.strikethrough(
      DIFF_ELLISION.repeat(layout.colWidth)
    );
    return `${blank} ${rule} ${this.verticalSeparator()} ${blank} ${rule}`;
  }

  private verticalSeparator(): string {
    return chalk.gray.dim(DIFF_SEPARATOR);
  }

  private sideBySideDiffRow(
    { left, right, oldText, newText }: SideBySideRowParams,
    layout: DiffRowLayout
  ): string[] {
    // Mirrors `collapsedRow`'s '<num> <cell> | <num> <cell>' layout: the
    // column separator sits between the two halves, not inside them. The row
    // is as tall as its taller half; the shorter one pads with blank cells so
    // the separator stays aligned across every physical row.
    const oldSegments = this.diffCellSegments(oldText, left, layout.colWidth);
    const newSegments = this.diffCellSegments(newText, right, layout.colWidth);
    const blankCell = ' '.repeat(layout.colWidth);
    const height = Math.max(oldSegments.length, newSegments.length);

    const rows: string[] = [];
    for (let index = 0; index < height; index++) {
      const first = index === 0;
      const oldHalf = [
        this.diffNumber(
          first ? left.lineNumberOriginal : undefined,
          layout.numberWidth
        ),
        oldSegments[index] ?? blankCell,
      ].join(' ');
      const newHalf = [
        this.diffNumber(
          first ? right.lineNumberModified : undefined,
          layout.numberWidth
        ),
        newSegments[index] ?? blankCell,
      ].join(' ');
      rows.push(`${oldHalf} ${this.verticalSeparator()} ${newHalf}`);
    }

    return rows;
  }

  private finishDiffRow(row: string): string {
    // The background wrappers only close their own background, so terminate
    // the row to keep nothing from bleeding into the next one or into the
    // rest of the frame.
    return row.includes(ESC) ? `${row}${ANSI_RESET}` : row;
  }

  /**
   * Highlights `source` once and returns it split back into lines, each entry
   * corresponding to the same-indexed line of `source`. Falls back to the
   * plain lines whenever highlighting cannot be trusted to be line-aligned.
   */
  private highlightDiffSide(source: string, lang: string): string[] {
    const plain = source.split('\n');

    if (!this.isFormattingEnabled || !isNonEmptyString(lang)) return plain;
    if (lang === DEFAULT_LANG) return plain;

    let highlighted: string;
    try {
      highlighted = highlightCli(source, {
        language: lang,
        ...this.codeHighlighting,
      });
    } catch {
      // Highlighting is decorative; plain text is still a correct diff.
      return plain;
    }

    // cli-highlight terminates a multi-line block with a newline but not a
    // single-line one, so normalise before splitting.
    if (highlighted.endsWith('\n')) {
      highlighted = highlighted.slice(0, -1);
    }

    const lines = highlighted.split('\n');

    // A highlighter that rewraps or expands would shift every row against its
    // line number. Misaligned color is worse than no color.
    return lines.length === plain.length ? lines : plain;
  }

  /**
   * {@link highlightDiffSide} memoised on the side's exact content and
   * language. Sides re-arrive verbatim on every re-parse of the same message
   * (terminal resize, component remount), so the highlight — the most
   * expensive step of diff rendering — runs once per message side.
   */
  private highlightDiffSideCached(source: string, lang: string): string[] {
    const key = `${lang}\u0000${source}`;
    const cached = this.highlightCache.get(key);
    if (isNotNil(cached)) return cached;

    const lines = this.highlightDiffSide(source, lang);
    if (this.highlightCache.size >= MAX_HIGHLIGHT_CACHE_ENTRIES) {
      const oldest = this.highlightCache.keys().next().value;
      if (isNotNil(oldest)) this.highlightCache.delete(oldest);
    }
    this.highlightCache.set(key, lines);
    return lines;
  }

  /**
   * Splits `text` into chunks of at most `maxWidth` display characters while
   * keeping the escape sequences attached to the text they decorate. A chunk
   * starting inside an open style re-opens that style, so wrapped text keeps
   * the color it was rendered with.
   */
  private wrapAnsi(text: string, maxWidth: number): string[] {
    if (maxWidth <= 0) return [''];
    if (this.textLength(text) <= maxWidth) return [text];

    const chunks: string[] = [];
    let chunk = '';
    let used = 0;
    let openStyles: string[] = [];

    for (const fragment of text.split(ANSI_FRAGMENT_RE)) {
      if (this.textLength(fragment) === 0) {
        chunk += fragment;
        if (fragment === ANSI_RESET) openStyles = [];
        else if (fragment.startsWith(ESC)) openStyles.push(fragment);
        continue;
      }

      for (const character of [...fragment]) {
        if (used === maxWidth) {
          chunks.push(chunk);
          chunk = openStyles.join('');
          used = 0;
        }
        chunk += character;
        used++;
      }
    }

    // A chunk holding no visible text is a trailing escape run; it belongs to
    // the chunk before it rather than to an empty extra row.
    if (this.textLength(chunk) > 0 || chunks.length === 0) {
      chunks.push(chunk);
      return chunks;
    }

    const last = chunks[chunks.length - 1] ?? '';
    chunks[chunks.length - 1] = last + chunk;
    return chunks;
  }

  private padRight(input: string, length: number): string {
    const currentLength = this.textLength(input);
    const padding = length - currentLength;
    return input + (padding > 0 ? ' '.repeat(padding) : '');
  }
}

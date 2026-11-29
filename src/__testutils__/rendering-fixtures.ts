import chalk from 'chalk';
import type { RenderableMessageBlock } from '../rendering/terminal-markdown-renderer/markdown-renderer';

/**
 * `highlightCode` short-circuits while formatting is disabled, so every test
 * pins `chalk.level` (and restores it) to exercise the highlighting path.
 */
export function withFormatting(run: () => void): void {
  const originalLevel = chalk.level;
  chalk.level = 2;
  try {
    run();
  } finally {
    chalk.level = originalLevel;
  }
}

/** Pins `chalk.level` to 0 so styled output renders as plain text. */
export function withoutFormatting(run: () => void): void {
  const originalLevel = chalk.level;
  chalk.level = 0;
  try {
    run();
  } finally {
    chalk.level = originalLevel;
  }
}

/** Unwraps a rendered lines block, asserting its kind. */
export function linesOf(block: RenderableMessageBlock | undefined): string[] {
  if (block?.kind !== 'lines') throw new Error('expected a lines block');
  return block.lines;
}

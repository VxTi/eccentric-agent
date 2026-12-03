import type { MaybePromise } from '../lib/types/types';
import type { RenderableMessageBlock } from '../rendering/terminal-markdown-renderer/markdown-renderer';
import chalk from 'chalk';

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
export async function withoutFormatting(
  run: () => MaybePromise<void>
): Promise<void> {
  const originalLevel = chalk.level;
  chalk.level = 0;
  try {
    return await run();
  } finally {
    chalk.level = originalLevel;
  }
}

/** Unwraps a rendered lines block, asserting its kind. */
export function getLinesFromMessageBlock(
  block: RenderableMessageBlock | undefined
): string[] {
  if (block?.kind !== 'lines') throw new Error('expected a lines block');
  return block.lines;
}

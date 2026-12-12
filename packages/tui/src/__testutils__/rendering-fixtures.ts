import type { RenderableMessageBlock } from '../terminal-markdown-renderer/markdown-renderer';

export {
  withFormatting,
  withoutFormatting,
} from '@eccentric-agent/utils/__testutils__/chalk-level';

/** Unwraps a rendered lines block, asserting its kind. */
export function getLinesFromMessageBlock(
  block: RenderableMessageBlock | undefined
): string[] {
  if (block?.kind !== 'lines') throw new Error('expected a lines block');
  return block.lines;
}

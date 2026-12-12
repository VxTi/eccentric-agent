import { describe, expect, it, vi } from 'vitest';

/**
 * The component imports `../button`, which pulls the hooks barrel whose
 * members reach `lib/state` and with it the whole agent graph — where a
 * circular import (`agent-base` → `tool-registry/skill` → `state` →
 * `agent.ts` → `tools` → `delegate-task` → `sub-agent` → `agent-base`)
 * crashes class evaluation when the graph is entered from a unit test. These
 * tests only exercise the pure helper, so stub the rendering hooks.
 */
vi.mock('../../hooks', async () => {
  const { isWithinBounds } = await import('../../hooks/use-pointer-focus');

  return {
    isWithinBounds,
    useScrollOffset: () => ({ current: 0 }),
    useMouse: () => undefined,
  };
});

import { collapseDiffLines } from './collapsible-diff';

describe('collapseDiffLines', () => {
  it('keeps lines that fit the budget whole', () => {
    const result = collapseDiffLines(['a', 'b', 'c'], 3);

    expect(result).toEqual({ visible: ['a', 'b', 'c'], hiddenCount: 0 });
  });

  it('keeps the first lines and reports the hidden tail', () => {
    const lines = Array.from({ length: 12 }, (_, i) => `row ${i + 1}`);
    const result = collapseDiffLines(lines, 8);

    expect(result.visible).toEqual(lines.slice(0, 8));
    expect(result.hiddenCount).toBe(4);
  });
});

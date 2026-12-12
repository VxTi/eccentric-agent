import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ useWindowSize: vi.fn() }));

vi.mock('ink', () => ({ useWindowSize: mocks.useWindowSize }));

import { useMinSize } from './use-window-size';

describe('useMinSize', () => {
  it('reports both dimensions as met when the window matches', () => {
    mocks.useWindowSize.mockReturnValue({ columns: 120, rows: 40 });

    expect(useMinSize({ width: 120, height: 40 })).toEqual({
      width: true,
      height: true,
    });
  });

  it('reports only the dimensions below their minimum as unmet', () => {
    mocks.useWindowSize.mockReturnValue({ columns: 60, rows: 40 });

    expect(useMinSize({ width: 80, height: 20 })).toEqual({
      width: false,
      height: true,
    });
  });

  it('does not swap columns and rows', () => {
    mocks.useWindowSize.mockReturnValue({ columns: 100, rows: 20 });

    expect(useMinSize({ width: 80, height: 40 })).toEqual({
      width: true,
      height: false,
    });
  });

  it('treats an omitted bound as always met', () => {
    mocks.useWindowSize.mockReturnValue({ columns: 0, rows: 0 });

    expect(useMinSize({ width: 80 })).toEqual({
      width: false,
      height: true,
    });
    expect(useMinSize({ height: 20 })).toEqual({
      width: true,
      height: false,
    });
  });
});

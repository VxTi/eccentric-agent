import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ useWindowSize: vi.fn() }));

vi.mock('ink', () => ({ useWindowSize: mocks.useWindowSize }));

import { useMinSize } from './use-window-size';

describe('useMinSize', () => {
  it('reports both dimensions as met when the window matches', () => {
    mocks.useWindowSize.mockReturnValue({ columns: 120, rows: 40 });

    expect(useMinSize({ columns: 120, rows: 40 })).toEqual({
      width: true,
      height: true,
    });
  });

  it('reports only the dimensions below their minimum as unmet', () => {
    mocks.useWindowSize.mockReturnValue({ columns: 60, rows: 40 });

    expect(useMinSize({ columns: 80, rows: 20 })).toEqual({
      width: false,
      height: true,
    });
  });

  it('treats an omitted bound as always met', () => {
    mocks.useWindowSize.mockReturnValue({ columns: 0, rows: 0 });

    expect(useMinSize({ columns: 80 })).toEqual({
      width: false,
      height: true,
    });
    expect(useMinSize({ rows: 20 })).toEqual({
      width: true,
      height: false,
    });
  });
});

import { describe, expect, it } from 'vitest';
import { getSelectionWindow } from './selection-window-list';

describe('getSelectionWindow', () => {
  it('centres the selected row in the window', () => {
    expect(getSelectionWindow(10, 20, 10)).toEqual({
      startIndex: 5,
      itemsAfter: 5,
    });
  });

  it('clamps the window at the top of the list', () => {
    expect(getSelectionWindow(2, 20, 10)).toEqual({
      startIndex: 0,
      itemsAfter: 10,
    });
  });

  it('clamps the window at the bottom of the list', () => {
    expect(getSelectionWindow(19, 20, 10)).toEqual({
      startIndex: 10,
      itemsAfter: 0,
    });
  });

  it('centres on odd-sized windows', () => {
    expect(getSelectionWindow(10, 20, 7)).toEqual({
      startIndex: 7,
      itemsAfter: 6,
    });
  });

  it('shows the whole list when it fits the window', () => {
    expect(getSelectionWindow(1, 3, 10)).toEqual({
      startIndex: 0,
      itemsAfter: 0,
    });
  });

  it('shows the whole list when it exactly fills the window', () => {
    expect(getSelectionWindow(4, 10, 10)).toEqual({
      startIndex: 0,
      itemsAfter: 0,
    });
  });
});

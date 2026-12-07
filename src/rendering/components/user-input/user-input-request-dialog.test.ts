import { describe, expect, it } from 'vitest';
import { optionRowsForViewport } from './user-input-request-dialog';

describe('optionRowsForViewport', () => {
  it('caps the visible rows at the maximum', () => {
    expect(optionRowsForViewport(50, 2)).toBe(14);
  });

  it('scales down with the viewport and heading height', () => {
    expect(optionRowsForViewport(30, 6)).toBe(12);
  });

  it('never shows fewer than the minimum rows', () => {
    expect(optionRowsForViewport(20, 6)).toBe(6);
    expect(optionRowsForViewport(8, 6)).toBe(6);
  });
});

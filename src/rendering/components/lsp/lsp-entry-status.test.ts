import { describe, expect, it } from 'vitest';
import {
  LSP_STATUS_COLORS,
  LSP_STATUS_MARKERS,
  canActivate,
} from './lsp-entry-status';

describe('LSP status markers', () => {
  it('maps every status to its marker glyph', () => {
    expect(LSP_STATUS_MARKERS).toEqual({
      active: '●',
      starting: '◐',
      failed: '✗',
      inactive: '○',
    });
  });
});

describe('LSP status colors', () => {
  it('maps every status to its color', () => {
    expect(LSP_STATUS_COLORS).toEqual({
      active: 'green',
      starting: '#A5D6FF',
      failed: 'red',
      inactive: 'gray',
    });
  });
});

describe('canActivate', () => {
  it('allows activation for inactive and failed servers', () => {
    expect(canActivate({ name: 'ts', status: 'inactive' })).toBe(true);
    expect(canActivate({ name: 'ts', status: 'failed', failure: 'boom' })).toBe(
      true
    );
  });

  it('rejects activation for active and starting servers', () => {
    expect(canActivate({ name: 'ts', status: 'active' })).toBe(false);
    expect(canActivate({ name: 'ts', status: 'starting' })).toBe(false);
  });
});

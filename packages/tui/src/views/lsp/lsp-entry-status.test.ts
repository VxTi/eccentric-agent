import { LspServerStatus } from '@eccentric-agent/core';
import { mockStatefulLspServer } from '@eccentric-agent/core/__testutils__';
import { describe, expect, it } from 'vitest';
import {
  canActivate,
  LSP_STATUS_COLORS,
  LSP_STATUS_MARKERS,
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
    expect(
      canActivate(
        mockStatefulLspServer({ name: 'ts', status: LspServerStatus.INACTIVE })
      )
    ).toBe(true);
    expect(
      canActivate(
        mockStatefulLspServer({
          name: 'ts',
          status: LspServerStatus.FAILED,
          failure: 'boom',
        })
      )
    ).toBe(true);
  });

  it('rejects activation for active and starting servers', () => {
    expect(
      canActivate(
        mockStatefulLspServer({ name: 'ts', status: LspServerStatus.ACTIVE })
      )
    ).toBe(false);
    expect(
      canActivate(
        mockStatefulLspServer({ name: 'ts', status: LspServerStatus.STARTING })
      )
    ).toBe(false);
  });
});

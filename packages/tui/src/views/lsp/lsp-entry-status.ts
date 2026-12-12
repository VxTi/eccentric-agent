import type { LspServerEntry, LspStatus } from '@eccentric-agent/core';
import { Color } from '@eccentric-agent/common';

export const LSP_STATUS_MARKERS: Record<LspStatus, string> = {
  active: '●',
  starting: '◐',
  failed: '✗',
  inactive: '○',
};

export const LSP_STATUS_COLORS: Record<LspStatus, string> = {
  active: Color.SUCCESS_FG,
  starting: Color.PRIMARY_FG,
  failed: Color.ERROR_FG,
  inactive: Color.DISABLED_FG,
};

export function canActivate(entry: LspServerEntry): boolean {
  return entry.status !== 'active' && entry.status !== 'starting';
}

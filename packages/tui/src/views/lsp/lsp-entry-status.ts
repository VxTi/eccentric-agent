import { LspServerStatus, type StatefulLspServer } from '@eccentric-agent/core';
import { Color } from '@eccentric-agent/utils';

export const LSP_STATUS_MARKERS: Record<LspServerStatus, string> = {
  active: '●',
  starting: '◐',
  failed: '✗',
  inactive: '○',
};

export const LSP_STATUS_COLORS: Record<LspServerStatus, string> = {
  active: Color.SUCCESS_FG,
  starting: Color.PRIMARY_FG,
  failed: Color.ERROR_FG,
  inactive: Color.DISABLED_FG,
};

export function canActivate(entry: StatefulLspServer): boolean {
  return (
    entry.status !== LspServerStatus.ACTIVE &&
    entry.status !== LspServerStatus.STARTING
  );
}

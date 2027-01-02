import { LspServerStatus, type StatefulLspServer } from '../lsp';

export function mockStatefulLspServer(
  updates: Partial<StatefulLspServer>
): StatefulLspServer {
  return {
    name: 'ts',
    status: LspServerStatus.ACTIVE,
    command: 'some-command',
    args: [],
    sourcePath: '/hello/world',
    ...updates,
  };
}

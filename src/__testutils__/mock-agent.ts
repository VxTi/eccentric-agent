import type { AgentBase } from '../lib/agent/agent-base';
import { FileCache } from '../lib/file-cache';

export interface MockAgentOptions {
  /** A function defers evaluation, e.g. to a temp directory created in `beforeAll`. */
  cwd: string | (() => string);
  fileCache?: FileCache;
}

/**
 * A stand-in for `AgentBase` carrying only what tool handlers actually touch.
 * Instantiating the real class drags in the notifier, task-list and context
 * machinery, which tool tests neither need nor want.
 */
export function createMockAgent({
  cwd,
  fileCache = new FileCache(),
}: MockAgentOptions): AgentBase {
  const agent = {
    fileCache,
    cwd,
  } as AgentBase;
  return agent;
}

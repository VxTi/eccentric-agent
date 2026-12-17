import { type Agent } from '@eccentric-agent/core';
import { type AcpAgentFactory } from './types';

export interface AcpSession {
  agent: Agent;
  /** Aborted only when the client connection drops, never by a turn cancel. */
  controller: AbortController;
  /** Live turn controllers; a cancel interrupts all of them at once. */
  pending: Set<AbortController>;
  /** Tail of the per-session turn chain: concurrent prompts never interleave. */
  turns: Promise<unknown>;
}

export type AcpSessions = Map<string, AcpSession>;

/** Builds the per-session state around a freshly created agent instance. */
export function createSession(
  factory: AcpAgentFactory,
  props: { cwd: string }
): AcpSession {
  const controller = new AbortController();
  const agent = factory({ cwd: props.cwd, signal: controller.signal });
  return { agent, controller, pending: new Set(), turns: Promise.resolve() };
}

/** Tears every session down once the client connection is gone. */
export function pruneSessions(sessions: AcpSessions): void {
  sessions.forEach(session => session.controller.abort());
  sessions.clear();
}

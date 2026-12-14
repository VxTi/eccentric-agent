import type { Agent } from '@eccentric-agent/core';

/** Only END_TURN and CANCELLED are currently produced; the other members
 *  mirror the ACP wire values for completeness. */
export enum AcpStopReason {
  END_TURN = 'end_turn',
  MAX_TOKENS = 'max_tokens',
  MAX_TURN_REQUESTS = 'max_turn_requests',
  REFUSAL = 'refusal',
  CANCELLED = 'cancelled',
}

export type AcpAgentFactory = (props: {
  cwd: string;
  signal: AbortSignal;
}) => Agent;

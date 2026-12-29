import type { Nullable } from '@vxti/typed';

/** The idle `stopReason` values a turn can report; only END_TURN, CANCELLED
 *  and ERROR are currently produced, the other members mirror the ACP wire
 *  values for completeness. */
export enum AcpStopReason {
  END_TURN = 'end_turn',
  MAX_TOKENS = 'max_tokens',
  MAX_TURN_REQUESTS = 'max_turn_requests',
  REFUSAL = 'refusal',
  CANCELLED = 'cancelled',
  ERROR = 'error',
}

/** The elicitation support a client advertises at `initialize`, reduced to
 *  what this agent consumes: whether form elicitation is advertised. Both
 *  protocol versions express the capability identically, so the engine
 *  captures it version-neutrally and the input-request gate reads only
 *  `form`. */
export interface ElicitationCapability extends Metadata {
  form?: Nullable<Metadata>;
  url?: Nullable<Metadata>;
}

interface Metadata {
  _meta?: Nullable<Record<string, unknown>>;
}

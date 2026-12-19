import { RequestError } from '@agentclientprotocol/sdk';
import {
  type IdempotencyKey,
  type PromptResponse,
} from '@agentclientprotocol/sdk/experimental/v2';
import { optional, type Optional } from '@eccentric-agent/utils';

/** The pending insertion acknowledgment of one `session/prompt` submission.
 *  Every request carrying the submission's idempotency key awaits the same
 *  acknowledgment, so a retry shares the original's outcome; settling twice
 *  is a no-op because the cancel sweep and the turn's own bookkeeping can
 *  both reach for it. */
export class PromptAck {
  public readonly messageId: string;
  public readonly key: Optional<IdempotencyKey>;
  /** Resolves with `{ messageId }` once the user message is inserted, or
   *  rejects with `-32800` when the prompt is dropped before insertion. */
  public readonly response: Promise<PromptResponse>;
  private readonly _settle: (response: PromptResponse) => void;
  private readonly _fail: (error: unknown) => void;
  private _settled = false;

  constructor(messageId: string, key: Optional<IdempotencyKey>) {
    this.messageId = messageId;
    this.key = key;
    let settleAck!: (response: PromptResponse) => void;
    let failAck!: (error: unknown) => void;
    this.response = new Promise<PromptResponse>((resolve, reject) => {
      settleAck = resolve;
      failAck = reject;
    });
    this._settle = settleAck;
    this._fail = failAck;
  }

  /** Resolves the pending requests with the message id. */
  public insert(): void {
    if (this._settled) return;
    this._settled = true;
    this._settle({ messageId: this.messageId });
  }

  /** Rejects the pending requests with `Request cancelled`. */
  public drop(): void {
    if (this._settled) return;
    this._settled = true;
    this._fail(RequestError.requestCancelled());
  }
}

/** Per-session bookkeeping for the `session/prompt` insertion contract: the
 *  acknowledgments of prompts received but not yet inserted, and the
 *  idempotency keys recorded with inserted user messages. Recognition is
 *  live-session scoped — the messages are not retained, so v2 only requires
 *  the key while the session stays active on a connection, which is exactly
 *  the registry's lifetime. */
export class PromptRegistry {
  /** Acknowledgments received but not yet inserted, keyed by message id. */
  private readonly _held = new Map<string, PromptAck>();
  private readonly _heldKeys = new Map<IdempotencyKey, PromptAck>();
  private readonly _recordedKeys = new Map<IdempotencyKey, string>();

  /** The message id an inserted submission recorded under `key`. */
  public messageIdOf(key: IdempotencyKey): Optional<string> {
    return optional(this._recordedKeys.get(key));
  }

  /** The pending acknowledgment of a held submission with this `key`: a
   *  retried key shares the first request's outcome instead of queueing a
   *  second prompt. */
  public heldAckOf(key: IdempotencyKey): Optional<PromptAck> {
    return optional(this._heldKeys.get(key));
  }

  /** Records a received-but-uninserted submission under its key, when given. */
  public hold(messageId: string, key?: IdempotencyKey): PromptAck {
    const ack = new PromptAck(messageId, optional(key));
    this._held.set(messageId, ack);
    if (ack.key.hasValue()) this._heldKeys.set(ack.key.value(), ack);
    return ack;
  }

  /** Settles the acknowledgment: the user message is inserted, so its
   *  idempotency key is recognized from now on. */
  public insert(ack: PromptAck): void {
    // Presence in `_held` is the unsettled mark; the turn whose message this
    // acknowledgment belongs to inserts exactly once.
    if (!this._held.delete(ack.messageId)) return;
    if (ack.key.hasValue()) {
      const key = ack.key.value();
      this._heldKeys.delete(key);
      this._recordedKeys.set(key, ack.messageId);
    }
    ack.insert();
  }

  /** Rejects one held acknowledgment with `-32800`. Its key is freed: the
   *  message was never inserted, so a retry with the key is a new
   *  submission. */
  public dropHeld(ack: PromptAck): void {
    if (!this._held.delete(ack.messageId)) return;
    if (ack.key.hasValue() && this._heldKeys.get(ack.key.value()) === ack) {
      this._heldKeys.delete(ack.key.value());
    }
    ack.drop();
  }

  /** Rejects every held acknowledgment — the `session/cancel` and connection
   *  close sweep for prompts received but not inserted. */
  public dropAllHeld(): void {
    for (const ack of [...this._held.values()]) this.dropHeld(ack);
  }
}

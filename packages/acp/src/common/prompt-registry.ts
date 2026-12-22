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
export class SessionPromptAcknowledgment {
  public readonly messageId: string;
  public readonly idempotencyKey: Optional<IdempotencyKey>;
  /** Resolves with `{ messageId }` once the user message is inserted, or
   *  rejects with `-32800` when the prompt is dropped before insertion. */
  public readonly insertionOutcome: Promise<PromptResponse>;
  private readonly _resolve: (response: PromptResponse) => void;
  private readonly _reject: (error: unknown) => void;
  private _hasSettled = false;

  constructor(messageId: string, key: Optional<IdempotencyKey>) {
    this.messageId = messageId;
    this.idempotencyKey = key;
    let settleAck!: (response: PromptResponse) => void;
    let failAck!: (error: unknown) => void;
    this.insertionOutcome = new Promise<PromptResponse>((resolve, reject) => {
      settleAck = resolve;
      failAck = reject;
    });
    this._resolve = settleAck;
    this._reject = failAck;
  }

  /** Resolves the pending requests with the message id. */
  public resolveAsInserted(): void {
    if (this._hasSettled) return;
    this._hasSettled = true;
    this._resolve({ messageId: this.messageId });
  }

  /** Rejects the pending requests with `Request cancelled`. */
  public rejectAsCancelled(): void {
    if (this._hasSettled) return;
    this._hasSettled = true;
    this._reject(RequestError.requestCancelled());
  }
}

/** Per-session bookkeeping for the `session/prompt` insertion contract: the
 *  acknowledgments of prompts received but not yet inserted, and the
 *  idempotency keys recorded with inserted user messages. Recognition is
 *  live-session scoped — the messages are not retained, so v2 only requires
 *  the key while the session stays active on a connection, which is exactly
 *  the registry's lifetime. */
export class SessionPromptRegistry {
  /** Acknowledgments received but not yet inserted, keyed by message id. */
  private readonly _pendingAcknowledgmentsByMessageId =
    new Map<string, SessionPromptAcknowledgment>();
  private readonly _pendingAcknowledgmentsByIdempotencyKey =
    new Map<IdempotencyKey, SessionPromptAcknowledgment>();
  private readonly _insertedMessageIdsByIdempotencyKey =
    new Map<IdempotencyKey, string>();

  /** The message id an inserted submission recorded under `key`. */
  public getInsertedMessageId(key: IdempotencyKey): Optional<string> {
    return optional(this._insertedMessageIdsByIdempotencyKey.get(key));
  }

  /** The pending acknowledgment of a pending submission with this `key`: a
   *  retried key shares the first request's outcome instead of queueing a
   *  second prompt. */
  public getPendingAcknowledgment(
    key: IdempotencyKey
  ): Optional<SessionPromptAcknowledgment> {
    return optional(this._pendingAcknowledgmentsByIdempotencyKey.get(key));
  }

  /** Records a received-but-uninserted submission under its key, when given. */
  public holdPendingSubmission(
    messageId: string,
    key?: IdempotencyKey
  ): SessionPromptAcknowledgment {
    const ack = new SessionPromptAcknowledgment(messageId, optional(key));
    this._pendingAcknowledgmentsByMessageId.set(messageId, ack);
    if (ack.idempotencyKey.hasValue())
      this._pendingAcknowledgmentsByIdempotencyKey.set(
        ack.idempotencyKey.value(),
        ack
      );
    return ack;
  }

  /** Settles the acknowledgment: the user message is inserted, so its
   *  idempotency key is recognized from now on. */
  public recordInsertion(ack: SessionPromptAcknowledgment): void {
    // Presence in `_pendingAcknowledgmentsByMessageId` is the unsettled mark;
    // the turn whose message this acknowledgment belongs to inserts exactly
    // once.
    if (!this._pendingAcknowledgmentsByMessageId.delete(ack.messageId)) return;
    if (ack.idempotencyKey.hasValue()) {
      const key = ack.idempotencyKey.value();
      this._pendingAcknowledgmentsByIdempotencyKey.delete(key);
      this._insertedMessageIdsByIdempotencyKey.set(key, ack.messageId);
    }
    ack.resolveAsInserted();
  }

  /** Rejects one pending acknowledgment with `-32800`. Its key is freed: the
   *  message was never inserted, so a retry with the key is a new
   *  submission. */
  public dropPendingAcknowledgment(
    ack: SessionPromptAcknowledgment
  ): void {
    if (!this._pendingAcknowledgmentsByMessageId.delete(ack.messageId)) return;
    if (
      ack.idempotencyKey.hasValue() &&
      this._pendingAcknowledgmentsByIdempotencyKey.get(
        ack.idempotencyKey.value()
      ) === ack
    ) {
      this._pendingAcknowledgmentsByIdempotencyKey.delete(
        ack.idempotencyKey.value()
      );
    }
    ack.rejectAsCancelled();
  }

  /** Rejects every pending acknowledgment — the `session/cancel` and
   *  connection close sweep for prompts received but not inserted. */
  public dropAllPendingAcknowledgments(): void {
    for (const ack of [...this._pendingAcknowledgmentsByMessageId.values()])
      this.dropPendingAcknowledgment(ack);
  }
}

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
  /** Resolves with `{ messageId }` once the user message is inserted, or
   *  rejects with `-32800` when the prompt is dropped before insertion. */
  public readonly insertionOutcome: Promise<PromptResponse>;
  private readonly _resolve: (response: PromptResponse) => void;
  private readonly _reject: (error: unknown) => void;
  private _hasSettled = false;

  constructor(
    public readonly messageId: string,
    public readonly idempotencyKey: Optional<IdempotencyKey>
  ) {
    const outcome = Promise.withResolvers<PromptResponse>();
    this.insertionOutcome = outcome.promise;
    this._resolve = outcome.resolve;
    this._reject = outcome.reject;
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
  private readonly _pendingAcknowledgmentsByMessageId = new Map<
    string,
    SessionPromptAcknowledgment
  >();
  private readonly _pendingAcknowledgmentsByIdempotencyKey = new Map<
    IdempotencyKey,
    SessionPromptAcknowledgment
  >();
  private readonly _insertedMessageIdsByIdempotencyKey = new Map<
    IdempotencyKey,
    string
  >();

  /** The message id an inserted submission recorded under `idempotencyKey`. */
  public getInsertedMessageId(
    idempotencyKey: IdempotencyKey
  ): Optional<string> {
    return optional(
      this._insertedMessageIdsByIdempotencyKey.get(idempotencyKey)
    );
  }

  /** The pending acknowledgment of a pending submission with this `key`: a
   *  retried key shares the first request's outcome instead of queueing a
   *  second prompt. */
  public getPendingAcknowledgment(
    idempotencyKey: IdempotencyKey
  ): Optional<SessionPromptAcknowledgment> {
    return optional(
      this._pendingAcknowledgmentsByIdempotencyKey.get(idempotencyKey)
    );
  }

  /** Records a received-but-uninserted submission under its key, when given. */
  public holdPendingSubmission(
    messageId: string,
    idempotencyKey?: IdempotencyKey
  ): SessionPromptAcknowledgment {
    const acknowledgment = new SessionPromptAcknowledgment(
      messageId,
      optional(idempotencyKey)
    );
    this._pendingAcknowledgmentsByMessageId.set(messageId, acknowledgment);
    if (acknowledgment.idempotencyKey.hasValue())
      this._pendingAcknowledgmentsByIdempotencyKey.set(
        acknowledgment.idempotencyKey.value(),
        acknowledgment
      );
    return acknowledgment;
  }

  /** Settles the acknowledgment: the user message is inserted, so its
   *  idempotency key is recognized from now on. */
  public recordInsertion(acknowledgment: SessionPromptAcknowledgment): void {
    // Presence in `_pendingAcknowledgmentsByMessageId` is the unsettled mark;
    // the turn whose message this acknowledgment belongs to inserts exactly
    // once.
    const { messageId } = acknowledgment;
    if (!this._pendingAcknowledgmentsByMessageId.delete(messageId)) return;
    if (acknowledgment.idempotencyKey.hasValue()) {
      const idempotencyKey = acknowledgment.idempotencyKey.value();
      this._pendingAcknowledgmentsByIdempotencyKey.delete(idempotencyKey);
      this._insertedMessageIdsByIdempotencyKey.set(
        idempotencyKey,
        acknowledgment.messageId
      );
    }
    acknowledgment.resolveAsInserted();
  }

  /** Rejects one pending acknowledgment with `-32800`. Its key is freed: the
   *  message was never inserted, so a retry with the key is a new
   *  submission. */
  public dropPendingAcknowledgment(
    acknowledgment: SessionPromptAcknowledgment
  ): void {
    const { messageId } = acknowledgment;
    if (!this._pendingAcknowledgmentsByMessageId.delete(messageId)) return;
    if (
      acknowledgment.idempotencyKey.hasValue() &&
      this._pendingAcknowledgmentsByIdempotencyKey.get(
        acknowledgment.idempotencyKey.value()
      ) === acknowledgment
    ) {
      this._pendingAcknowledgmentsByIdempotencyKey.delete(
        acknowledgment.idempotencyKey.value()
      );
    }
    acknowledgment.rejectAsCancelled();
  }

  /** Rejects every pending acknowledgment — the `session/cancel` and
   *  connection close sweep for prompts received but not inserted. */
  public dropAllPendingAcknowledgments(): void {
    for (const acknowledgment of [
      ...this._pendingAcknowledgmentsByMessageId.values(),
    ])
      this.dropPendingAcknowledgment(acknowledgment);
  }
}

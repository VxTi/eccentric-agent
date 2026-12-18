import { isNil, isNotNil, type NonEmptyArray } from '@vxti/typed';
import { v7 as uuid } from 'uuid';
import type { SessionRef } from '../../session';
import {
  emitEvent,
  EventName,
  type InputOption,
  subscribeEvent,
  unsubscribeEvent,
  type UserInputRequest,
  type UserInputResponseEvent,
  type SelectedInputOption,
} from '../events';

export function requestUserInput<
  T = string,
  TCancellable extends true | false = false,
>(
  props: Omit<UserInputRequest<T>, 'channelId' | 'sessionId'> & {
    /** The session issuing the request; its id is stamped onto the payload. */
    session: SessionRef;
    /**
     * Rejects the promise if no user response arrives within this many
     * milliseconds. Callers must decide how to treat the rejection (e.g. as
     * a denial); it is never silently swallowed.
     */
    timeoutMs?: number;
    /**
     * Rejects the promise as soon as this signal aborts (or immediately when
     * the signal is already aborted), so a cancelled caller never waits on a
     * user who will never answer.
     */
    signal?: AbortSignal;
    cancellable?: TCancellable;
  }
): TCancellable extends true
  ? Promise<NonEmptyArray<SelectedInputOption<T>>>
  : Promise<NonEmptyArray<InputOption<T>>> {
  const { timeoutMs, signal, session, ...request } = props;
  const channelId = uuid();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      rejectWith(
        `User input request "${request.title ?? channelId}" was aborted.`
      );
    };

    const cleanup = () => {
      unsubscribeEvent(EventName.INPUT_RESPONSE, handler);
      if (isNotNil(timer)) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };

    const rejectWith = (reason: string) => {
      cleanup();
      reject(new Error(reason));
    };

    const handler = (event: UserInputResponseEvent<any>) => {
      // Ensure we don't accept a response of another channel or another
      // session: a session must never answer another session's prompt.
      if (
        event.detail.channelId !== channelId ||
        event.detail.sessionId !== session.sessionId
      ) {
        return;
      }
      cleanup();
      resolve(event.detail.options);
    };

    const timer = !isNil(timeoutMs)
      ? setTimeout(
          () =>
            rejectWith(
              `User input request "${request.title ?? channelId}" timed out after ${timeoutMs} ms.`
            ),
          timeoutMs
        )
      : undefined;

    if (signal?.aborted) {
      onAbort();
      return;
    }

    subscribeEvent(EventName.INPUT_RESPONSE, handler);
    signal?.addEventListener('abort', onAbort);
    emitEvent(EventName.REQUEST_INPUT, {
      ...request,
      channelId,
      sessionId: session.sessionId,
    });
  }) as never;
}

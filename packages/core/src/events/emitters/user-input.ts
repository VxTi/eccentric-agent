import { isNil, isNotNil, type NonEmptyArray } from '@vxti/typed';
import { v7 as uuid } from 'uuid';
import type { SessionId } from '../../session/common';
import type { SessionEventEmitter } from '../../session/session-event-emitter';
import {
  EventName,
  type InputOption,
  subscribeEvent,
  unsubscribeEvent,
  type UserInputRequest,
  type UserInputResponseEvent,
  type SelectedInputOption,
} from '../events';

type InputProps<T, TCancellable extends boolean> = Omit<
  UserInputRequest<T>,
  'channelId' | 'sessionId'
> & {
  sessionId: SessionId;
  eventEmitter: SessionEventEmitter;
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
};

export function requestUserInput<T = string>(
  props: InputProps<T, true>
): Promise<NonEmptyArray<SelectedInputOption<T>>>;

export function requestUserInput<T = string>(
  props: InputProps<T, false>
): Promise<NonEmptyArray<InputOption<T>>>;

export function requestUserInput<
  T = string,
  TCancellable extends true | false = false,
>(
  props: InputProps<T, TCancellable>
): Promise<
  NonEmptyArray<InputOption<T>> | NonEmptyArray<SelectedInputOption<T>>
> {
  const { timeoutMs, signal, sessionId, eventEmitter, ...request } = props;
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
        event.detail.sessionId !== sessionId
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
    eventEmitter.emitRequestInput({ ...request, channelId });
  });
}

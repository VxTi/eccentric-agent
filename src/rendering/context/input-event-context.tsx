import { type Key, useInput } from 'ink';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
} from 'react';

export interface KeyPressPayload {
  char: string;
  key: Key;
}

export interface KeyPressEvent extends KeyPressPayload {
  /**
   * Claims the key press: later handlers and the input field's own handling
   * will not see it.
   */
  stopPropagation(): void;
}

export type KeyPressHandler = (event: KeyPressEvent) => void;

export interface KeyPressDispatcher {
  subscribe: (handler: KeyPressHandler) => () => void;
  dispatch: (payload: KeyPressPayload) => boolean;
}

export function createKeyPressDispatcher(): KeyPressDispatcher {
  const handlers = new Set<KeyPressHandler>();

  return {
    subscribe(handler) {
      handlers.add(handler);
      return () => {
        handlers.delete(handler);
      };
    },
    dispatch({ char, key }) {
      // Typed as plain `boolean` rather than inferring from `false`: the only
      // write happens inside the stopPropagation closure, which TypeScript's
      // control-flow analysis does not track, and the literal `false`
      // narrowing would flag the check below as always-falsy.
      const state = { stopped: false };
      const event: KeyPressEvent = {
        char,
        key,
        stopPropagation: () => {
          state.stopped = true;
        },
      };

      for (const handler of handlers) {
        handler(event);

        if (state.stopped) return true;
      }

      return false;
    },
  };
}

export interface EventWrapperContextInstance {
  subscribeKeyPress: (handler: KeyPressHandler) => () => void;
}

export const InputEventContext = createContext<
  EventWrapperContextInstance | undefined
>(undefined);

export function useEventWrapper(): EventWrapperContextInstance {
  const context = useContext(InputEventContext);

  if (!context) {
    throw new Error(
      'useEventWrapper must be used within an EventWrapperProvider'
    );
  }
  return context;
}

/**
 * Subscribes to key presses dispatched by the `EventWrapperProvider`. Call
 * `event.stopPropagation()` to claim the key press, keeping it away from
 * later handlers.
 */
export function useKeyPress(handler: KeyPressHandler): void {
  const { subscribeKeyPress } = useEventWrapper();

  const handlerRef = useRef(handler);
  handlerRef.current = handler;

  const dispatchToLatest = useCallback(
    (event: KeyPressEvent) => handlerRef.current(event),
    []
  );

  useEffect(
    () => subscribeKeyPress(dispatchToLatest),
    [dispatchToLatest, subscribeKeyPress]
  );
}

export function EventWrapperProvider({ children }: { children: ReactNode }) {
  const dispatcher = useRef<KeyPressDispatcher>(createKeyPressDispatcher());

  useInput((char, key) => {
    dispatcher.current.dispatch({ char, key });
  });

  return (
    <InputEventContext.Provider
      value={{ subscribeKeyPress: dispatcher.current.subscribe }}
    >
      {children}
    </InputEventContext.Provider>
  );
}

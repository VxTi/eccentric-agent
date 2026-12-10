import { isNil } from '@vxti/typed';
import { useInput } from 'ink';
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
} from 'react';
import { isKeyCombinationPressed } from '../../lib/events/key-combination';
import { mouseEventEmitter } from '../../lib/mouse-input';
import type {
  Event,
  EventHandler,
  EventPayload,
  EventType,
} from '../../lib/events/types';

export interface EventDispatcher {
  subscribe: <T extends EventType>(
    type: T,
    handler: EventHandler<Extract<Event, { type: T }>>
  ) => () => void;
  dispatch: (payload: EventPayload) => boolean;
}

export function createEventDispatcher(): EventDispatcher {
  const handlerRegistry = new Map<EventType, Set<EventHandler>>();

  return {
    subscribe(type, handler) {
      // The registry is keyed by event type, so a handler only ever receives
      // events of the type it subscribed to; the union type is erased here.
      const registered = handler as EventHandler;
      const handlers = handlerRegistry.getOrInsert(type, new Set());
      handlers.add(registered);
      return () => {
        handlers.delete(registered);
      };
    },
    dispatch(payload) {
      const handlers = handlerRegistry.get(payload.type);
      if (isNil(handlers)) return false; // No handlers registered

      // Typed as plain `boolean` rather than inferring from `false`: the only
      // write happens inside the stopPropagation closure, which TypeScript's
      // control-flow analysis does not track, and the literal `false`
      // narrowing would flag the check below as always-falsy.
      const state = { stopped: false };
      const event: Event = {
        ...payload,
        stopPropagating: () => {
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

export interface InputEventContextInstance {
  subscribe: <T extends EventType>(
    type: T,
    handler: EventHandler<Extract<Event, { type: T }>>
  ) => void;
}

export const InputEventContext = createContext<
  InputEventContextInstance | undefined
>(undefined);

export function useEventWrapper(): InputEventContextInstance {
  const context = useContext(InputEventContext);

  if (!context) {
    throw new Error(
      'useEventWrapper must be used within an EventWrapperProvider'
    );
  }
  return context;
}

export function EventWrapperProvider({ children }: { children: ReactNode }) {
  const eventDispatcher = useRef(createEventDispatcher());

  // The only place that subscribes to the raw emitter; every hook consumer
  // hangs off the subscriptions on the context value instead.
  useEffect(() => {
    const dispatcher = eventDispatcher.current;

    const onMouseEvent = (event: EventPayload): boolean =>
      dispatcher.dispatch(event);

    mouseEventEmitter.on('mouse', onMouseEvent);
    return () => {
      mouseEventEmitter.off('mouse', onMouseEvent);
    };
  }, []);

  useInput((char, key) => {
    eventDispatcher.current.dispatch({
      type: 'keypress',
      char,
      key,
      isKeyCombinationPressed: combinations =>
        [combinations]
          .flat()
          .some(combination =>
            isKeyCombinationPressed(combination, { char, key })
          ),
    });
  });

  return (
    <InputEventContext.Provider
      value={{ subscribe: eventDispatcher.current.subscribe }}
    >
      {children}
    </InputEventContext.Provider>
  );
}

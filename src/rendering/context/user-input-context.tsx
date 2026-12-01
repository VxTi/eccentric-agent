import {
  type Suggestions,
  getInputSuggestions,
  hasSuggestionQuery,
} from '../../lib/input/suggestions';
import {
  isEmptyString,
  isNil,
  isNonEmptyArray,
  isNonEmptyString,
  type Nullable,
} from '@vxti/typed';
import { type DOMElement, type Key, useInput, usePaste } from 'ink';
import {
  createContext,
  type Dispatch,
  type ReactNode,
  type RefObject,
  type SetStateAction,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import { v7 as uuid } from 'uuid';
import {
  EventName,
  eventOn,
  type UserInputRequest,
  type UserInputRequestEvent,
} from '../../lib/events/events';
import { extractMentionedPaths } from '../../lib/agent/rag/file-retrieval';
import {
  type CursorPosition,
  getCursorPosition,
  moveCursorVertically,
} from '../../lib/cursor-position';
import { type Optional, wrapOptional } from '../../lib/optional';
import { useAppSelector } from '../../lib/state';
import { AppView } from '../../lib/types/ui';
import { formatReferencedFiles } from '../../lib/utils/message-utils';
import { useAgent } from '../hooks';
import { useAppView } from './app-view-context';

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

// Suggestion lookups hit the file system; debouncing collapses the burst of
// requests a burst of keystrokes would otherwise trigger.
const SUGGESTIONS_DEBOUNCE_MS = 100;

export interface InputRequestState {
  id: string;
  request: UserInputRequest;
  suggestionIndex: number;
}

export interface InputState {
  value: string;
  offset: number;
  cursor: CursorPosition;
}

// The state passed to setInput; cursor is derived from value and offset on read.
type InputStateUpdate = Omit<InputState, 'cursor'>;

export interface InputAreaContextInstance {
  input: InputState;
  setInput: Dispatch<SetStateAction<InputStateUpdate>>;
  inputRequest?: InputRequestState | undefined;
  setInputRequest: Dispatch<SetStateAction<InputRequestState | undefined>>;
  inputRef: RefObject<DOMElement | null>;

  subscribeKeyPress: (handler: KeyPressHandler) => () => void;

  suggestions: Nullable<Suggestions>;
  setSuggestions: Dispatch<SetStateAction<Nullable<Suggestions>>>;
}

export const UserInputContext = createContext<
  InputAreaContextInstance | undefined
>(undefined);

/**
 * Accesses the user input field state provided by a `UserInputContextProvider` ancestor.
 *
 * @returns The current `UserInputContextInstance` for reading and updating the input field.
 */
export function useInputArea(): InputAreaContextInstance {
  const context = useContext(UserInputContext);

  if (!context) {
    throw new Error(
      'useUserInputField must be used within a UserInputContextProvider'
    );
  }
  return context;
}

/**
 * Subscribes to key presses dispatched by the `UserInputProvider`, ahead of
 * the input field's own handling. Call `event.stopPropagation()` to claim the
 * key press, keeping it away from later handlers and the input field.
 */
export function useKeyPress(handler: KeyPressHandler): void {
  const { subscribeKeyPress } = useInputArea();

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

export function UserInputProvider({ children }: { children: ReactNode }) {
  const inputRef = useRef<DOMElement>(null);
  const keyPressDispatcher = useRef<KeyPressDispatcher>(
    createKeyPressDispatcher()
  ).current;

  const [suggestions, setSuggestions] = useState<Nullable<Suggestions>>();

  // Pending input requests are served one at a time, oldest first. New requests
  // are appended to the tail; the head is the one currently shown. Without this
  // a second request would overwrite the first, leaving its awaiter hung.
  const [requestQueue, setRequestQueue] = useState<InputRequestState[]>([]);
  const inputRequest = requestQueue[0];

  // Preserve the single-request setter contract: `undefined` dismisses the
  // current request and advances to the next queued one; a concrete value
  // replaces the head in place.
  const setInputRequest = useCallback<
    Dispatch<SetStateAction<InputRequestState | undefined>>
  >(action => {
    setRequestQueue(prev => {
      const current = prev[0];
      const next = typeof action === 'function' ? action(current) : action;

      if (isNil(next)) return prev.slice(1);
      return [next, ...prev.slice(1)];
    });
  }, []);

  const [inputState, setInput] = useState<InputStateUpdate>({
    offset: 0,
    value: '',
  });
  const safeOffset = Math.max(
    0,
    Math.min(inputState.offset, inputState.value.length)
  );
  const input: InputState = {
    ...inputState,
    offset: safeOffset,
    cursor: getCursorPosition(inputState.value, safeOffset),
  };
  const { value, offset } = input;

  const { controller } = useAppSelector(state => state.app);
  const historyEntries = useAppSelector(state => state.agent.messageHistory);
  const { submitMessage, toggleAutoApprove, agent } = useAgent();
  const { view } = useAppView();

  // Position within `historyEntries` while recalling past prompts with the
  // arrows; `null` means history mode is off. Kept in a ref because the
  // recalled text itself lives in `input` and must not re-render through here.
  const historyIndex = useRef<number | null>(null);
  useEffect(() => {
    if (!hasSuggestionQuery(value.slice(0, offset))) {
      setSuggestions(undefined);
      return;
    }

    let cancelled = false;

    const timeout = setTimeout(() => {
      getInputSuggestions(value, offset, agent)
        .then(res => {
          if (!cancelled) setSuggestions(res);
        })
        .catch(() => {
          if (!cancelled) setSuggestions(undefined);
        });
    }, SUGGESTIONS_DEBOUNCE_MS);

    return () => {
      cancelled = true;
      clearTimeout(timeout);
    };
  }, [value, agent, offset]);
  useEffect(() => {
    return eventOn(
      EventName.REQUEST_INPUT,
      ({ detail }: UserInputRequestEvent<string>) => {
        setRequestQueue(prev => [
          ...prev,
          { id: uuid(), request: detail, suggestionIndex: 0 },
        ]);
      }
    );
  }, []);

  const handleSubmitMessage = () => {
    const referencedFiles = extractMentionedPaths(value);
    submitMessage(formatReferencedFiles(value), { referencedFiles });
    historyIndex.current = null;
    setInput({ value: '', offset: 0 });
  };

  /**
   * Recalls previously submitted prompts with the arrow keys. Up enters
   * history mode from an empty input and steps towards older entries; Down
   * steps back towards newer ones and leaves history mode once past the
   * newest, restoring the empty input. Any typed edit exits history mode.
   */
  const browseHistory = useCallback(
    (older: boolean): void => {
      if (!isNonEmptyArray(historyEntries)) return;

      if (older) {
        // Recall only starts from an empty input; once browsing, an emptied
        // input (e.g. after a suggestion command) restarts from the newest.
        if (historyIndex.current === null && !isEmptyString(value)) return;

        const index =
          historyIndex.current === null || isEmptyString(value)
            ? historyEntries.length - 1
            : Math.max(0, historyIndex.current - 1);
        historyIndex.current = index;
        const valueAtIndex = historyEntries[index];
        if (!isNonEmptyString(valueAtIndex)) return;
        setInput({
          value: valueAtIndex,
          offset: valueAtIndex.length,
        });
        return;
      }

      if (historyIndex.current === null) return;

      const index = historyIndex.current + 1;
      historyIndex.current = index < historyEntries.length ? index : null;

      const valueAtIndex = historyEntries[index];
      if (!isNonEmptyString(valueAtIndex)) return;
      setInput(
        index < historyEntries.length
          ? {
              value: valueAtIndex,
              offset: valueAtIndex.length,
            }
          : { value: '', offset: 0 }
      );
    },
    [historyEntries, value]
  );

  usePaste(text => {
    setInput(prev => ({
      value: prev.value.slice(0, offset) + text + prev.value.slice(offset),
      offset: offset + text.length,
    }));
  });

  useInput(
    (inputChar, key) => {
      // Subscribers run first: a handler that claims the key press keeps it
      // away from both later handlers and the input editing below.
      if (keyPressDispatcher.dispatch({ char: inputChar, key })) return;

      // Ctrl+C interrupts an in-flight turn so the user can redirect the agent
      // with a follow-up message; only once the agent is idle does it quit.
      if (key.ctrl && inputChar === 'c') {
        if (agent.streaming) {
          agent.cancelStreaming();
          return;
        }

        controller.abort();
        return;
      }

      // Ctrl+A toggles Auto mode (auto-approve safe shell commands).
      if (key.ctrl && inputChar === 'a') {
        toggleAutoApprove();
        return;
      }

      // When suggestions are open, Enter/Tab belong to the suggestion list (it
      // picks the highlighted entry), so don't also submit the message here.
      // Arrow keys fall through: Up/Down are ignored by handleInput below and
      // used by the list for navigation, Left/Right still move the cursor.
      if (isNonEmptyArray(suggestions?.values) && (key.return || key.tab)) {
        return;
      }

      if (key.return && !key.shift) {
        handleSubmitMessage();
        return;
      }

      // History recall owns the arrows while it is in progress, and when the
      // input is single-line. Multi-line input navigates between lines with
      // Up/Down in handleInput instead, so recall only resumes once editing
      // has abandoned it.
      const isRecallingHistory = historyIndex.current !== null;
      if (
        !isNonEmptyArray(suggestions?.values) &&
        (key.upArrow || key.downArrow) &&
        (isRecallingHistory || !value.includes('\n'))
      ) {
        browseHistory(key.upArrow);
        return;
      }

      const change = handleInput(inputChar, value, offset, key);

      if (change.hasValue) {
        const { offset, value } = change.value();

        // Editing the text abandons history recall; a pure cursor move (no
        // new value) keeps the position so Up/Down can resume where they were.
        if (isNonEmptyString(value)) {
          historyIndex.current = null;
        }

        setInput(prev => ({
          offset,
          value: value ?? prev.value,
        }));
      }
    },
    { isActive: isNil(inputRequest) && view === AppView.CHAT }
  );

  return (
    <UserInputContext.Provider
      value={{
        suggestions,
        setSuggestions,
        input,
        setInput,
        inputRequest,
        setInputRequest,
        inputRef,
        subscribeKeyPress: keyPressDispatcher.subscribe,
      }}
    >
      {children}
    </UserInputContext.Provider>
  );
}

function handleInput(
  inputChar: string,
  input: string,
  cursorOffset: number,
  key: Key
): Optional<{ value?: string; offset: number }> {
  return wrapOptional(() => {
    const skipWord = key.ctrl || key.meta || key.super;

    // macOS terminals with "Option as Meta" send Option+Left/Right as
    // Meta+b / Meta+f (ESC b / ESC f) rather than as arrow escape sequences,
    // so the arrow flags are not set. Treat those as word-wise movement too.
    const metaWord =
      key.meta && !key.leftArrow && !key.rightArrow
        ? inputChar === 'b'
          ? -1
          : inputChar === 'f'
            ? 1
            : 0
        : 0;

    // Word deletion: Option+Delete (meta+backspace) removes the word before
    // the cursor; Option+fn+Delete (meta+delete) removes the word after it.
    const deleteWord = skipWord ? (key.backspace ? -1 : key.delete ? 1 : 0) : 0;

    if (key.upArrow || key.downArrow) {
      const offset = moveCursorVertically(
        input,
        cursorOffset,
        key.upArrow ? -1 : 1
      );
      return isNil(offset) ? undefined : { offset };
    }

    const direction = key.leftArrow
      ? -1
      : key.rightArrow
        ? 1
        : metaWord !== 0
          ? metaWord
          : deleteWord;

    if (direction !== 0 && !skipWord) {
      // If ctrl is not pressed we just move the cursor by one
      return {
        offset: Math.max(0, Math.min(cursorOffset + direction, input.length)),
      };
    }

    // No change if already at the start and going left
    if (direction === -1 && cursorOffset === 0) return undefined;

    if (skipWord && direction !== 0) {
      const nextIndex = findWordBoundary(input, cursorOffset, direction);
      const isDelete = key.backspace || key.delete;

      if (direction === -1) {
        return {
          offset: nextIndex,
          ...(isDelete
            ? { value: input.slice(0, nextIndex) + input.slice(cursorOffset) }
            : {}),
        };
      }

      return {
        offset: isDelete ? cursorOffset : nextIndex,
        ...(isDelete
          ? { value: input.slice(0, cursorOffset) + input.slice(nextIndex) }
          : {}),
      };
    }

    // Deleting characters
    if (key.backspace) {
      if (cursorOffset === 0) return;

      return {
        offset: cursorOffset - 1,
        value: input.slice(0, cursorOffset - 1) + input.slice(cursorOffset),
      };
    }

    const insert = key.return && key.shift ? '\n' : inputChar;

    // Handle regular input
    const newValue =
      input.slice(0, cursorOffset) + insert + input.slice(cursorOffset);
    return {
      value: newValue,
      offset: cursorOffset + 1,
    };
  });
}

/**
 * Finds the cursor position one word away from `cursorOffset`. Going left skips
 * any spaces immediately before the cursor, then the word before those; going
 * right skips any spaces at the cursor, then the word after them.
 */
function findWordBoundary(
  input: string,
  cursorOffset: number,
  direction: number
): number {
  let index = cursorOffset;

  if (direction < 0) {
    while (index > 0 && input[index - 1] === ' ') index--;
    while (index > 0 && input[index - 1] !== ' ') index--;
  } else {
    while (index < input.length && input[index] === ' ') index++;
    while (index < input.length && input[index] !== ' ') index++;
  }

  return index;
}

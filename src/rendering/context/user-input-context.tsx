import { KeyCombination } from '../../lib/constants';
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
  isNotNil,
  type Nullable,
} from '@vxti/typed';
import { type DOMElement, usePaste } from 'ink';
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
} from '../../lib/cursor-position';
import {
  applyChunk,
  handleInput,
  isChunkEvent,
} from '../../lib/input/handle-input';
import { useAppSelector } from '../../lib/state';
import { AppView } from '../../lib/types/ui';
import { formatReferencedFiles } from '../../lib/utils/message-utils';
import { useAgent, useKeyPress } from '../hooks';
import { useAppView } from './app-view-context';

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

export function UserInputProvider({ children }: { children: ReactNode }) {
  const inputRef = useRef<DOMElement>(null);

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

  const [inputState, setInputState] = useState<InputStateUpdate>({
    offset: 0,
    value: '',
  });

  // Synchronous mirror of the input state. Ink delivers bursts of keypresses
  // within a single tick, before React re-renders; computing each keystroke
  // against the render closure would insert every character of the burst at
  // the same stale offset. The mirror lets each event in a burst see the
  // previous one's result.
  const inputStateRef = useRef(inputState);

  const setInput = useCallback<Dispatch<SetStateAction<InputStateUpdate>>>(
    action => {
      const isFn = typeof action === 'function';
      const resolved = isFn ? action(inputStateRef.current) : action;

      const next = clampOffset(resolved);
      inputStateRef.current = next;
      setInputState(next);
    },
    []
  );

  const input: InputState = {
    ...inputState,
    cursor: getCursorPosition(inputState.value, inputState.offset),
  };
  const { value, offset } = input;

  const { controller } = useAppSelector(state => state.app);
  const historyEntries = useAppSelector(state => state.agent.messageHistory);
  const { submitMessage, toggleAutoApprove, agent } = useAgent();
  const { view } = useAppView();

  // Position within `historyEntries` while recalling past prompts with the
  // arrows; `null` means history mode is off. Kept in a ref because the
  // recalled text itself lives in `input` and must not re-render through here.
  const historyIndex = useRef<Nullable<number>>(null);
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

  const handleSubmitMessage = (currentValue: string) => {
    const referencedFiles = extractMentionedPaths(currentValue);
    submitMessage(formatReferencedFiles(currentValue), { referencedFiles });
    historyIndex.current = null;
    setInput({ value: '', offset: 0 });
  };

  // A coalesced chunk can carry Enter presses inside it (the parsed key has no
  // `return` flag then), so its segments are folded over the input state in
  // order: text inserts, submits, more inserts into the fresh input.
  const applyChunkToInput = (chunk: string): void => {
    const { value, offset } = inputStateRef.current;

    for (const action of applyChunk(chunk, value, offset)) {
      if (action.type === 'submit') {
        handleSubmitMessage(action.text);
        continue;
      }

      if (isNonEmptyString(action.value)) {
        historyIndex.current = null;
      }
      setInput({ value: action.value, offset: action.offset });
    }
  };

  /**
   * Recalls previously submitted prompts with the arrow keys. Up enters
   * history mode from an empty input and steps towards older entries; Down
   * steps back towards newer ones and leaves history mode once past the
   * newest, restoring the empty input. Any typed edit exits history mode.
   */
  const browseHistory = useCallback(
    (older: boolean, currentValue: string): void => {
      if (!isNonEmptyArray(historyEntries)) return;
      const historyIdx = historyIndex.current;

      if (older) {
        // Recall only starts from an empty input; once browsing, an emptied
        // input (e.g. after a suggestion command) restarts from the newest.
        if (isNil(historyIdx) && !isEmptyString(currentValue)) return;

        const index =
          isNil(historyIdx) || isEmptyString(currentValue)
            ? historyEntries.length - 1
            : Math.max(0, historyIdx - 1);
        historyIndex.current = index;
        const valueAtIndex = historyEntries[index];
        if (!isNonEmptyString(valueAtIndex)) return;
        setInput({
          value: valueAtIndex,
          offset: valueAtIndex.length,
        });
        return;
      }

      if (isNil(historyIdx)) return;

      const index = historyIdx + 1;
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
    [historyEntries, setInput]
  );

  usePaste(text => {
    setInput(prev => ({
      value:
        prev.value.slice(0, prev.offset) + text + prev.value.slice(prev.offset),
      offset: prev.offset + text.length,
    }));
  });

  useKeyPress(event => {
    if (!isNil(inputRequest) || view !== AppView.CHAT) return;

    const { char: inputChar, key } = event;

    // Fresh per event: a burst of keypresses dispatched before the next render
    // must each build on the previous one's result, not on this render's state.
    const { value, offset } = inputStateRef.current;

    // Ctrl+C interrupts an in-flight turn so the user can redirect the agent
    // with a follow-up message; only once the agent is idle does it quit.
    if (event.isKeyCombinationPressed(KeyCombination.INTERRUPT_TURN)) {
      if (agent.streaming) {
        agent.cancelStreaming();
        return;
      }

      controller.abort();
      return;
    }

    // Ctrl+A toggles Auto mode (auto-approve safe shell commands).
    if (event.isKeyCombinationPressed(KeyCombination.AUTO_MODE)) {
      toggleAutoApprove();
      return;
    }

    // When suggestions are open, Enter/Tab belong to the suggestion list (it
    // picks the highlighted entry), so don't also submit the message here.
    // Arrow keys fall through: Up/Down are ignored by handleInput below and
    // used by the list for navigation, Left/Right still move the cursor.
    if (
      isNonEmptyArray(suggestions?.values) &&
      event.isKeyCombinationPressed(...KeyCombination.PICK_SELECTION)
    ) {
      return;
    }

    if (key.return && !key.shift) {
      handleSubmitMessage(value);
      return;
    }

    // History recall owns the arrows while it is in progress, and when the
    // input is single-line. Multi-line input navigates between lines with
    // Up/Down in handleInput instead, so recall only resumes once editing
    // has abandoned it.
    const isRecallingHistory = isNotNil(historyIndex.current);
    if (
      !isNonEmptyArray(suggestions?.values) &&
      (key.upArrow || key.downArrow) &&
      (isRecallingHistory || !value.includes('\n'))
    ) {
      browseHistory(key.upArrow, value);
      return;
    }

    if (isChunkEvent(inputChar, key)) {
      applyChunkToInput(inputChar);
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
  });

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
      }}
    >
      {children}
    </UserInputContext.Provider>
  );
}

function clampOffset(state: InputStateUpdate): InputStateUpdate {
  return {
    ...state,
    offset: Math.max(0, Math.min(state.offset, state.value.length)),
  };
}

import type { Fn } from '../../../lib/types/types';
import {
  isNil,
  isNonEmptyArray,
  isNonEmptyString,
  isNotNil,
  type Nullable,
} from '@vxti/typed';
import { Box, type DOMElement, Text, useBoxMetrics } from 'ink';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
} from 'react';
import { emitMessage } from '../../../lib/events/emitters/messaging';
import {
  processCommand,
  type Suggestion,
  SuggestionType,
} from '../../../lib/input/suggestions';
import { MessageType } from '../../../lib/types/messages';
import { Color } from '../../../lib/ui/colors';
import { ellipsize, Position } from '@/utils';
import { useInputArea } from '../../context/user-input-context';
import { useAgent, useKeyPress } from '../../hooks';
import { SelectionWindowList } from '../primitives/selection-window-list';
import { PrefixSymbol } from '../primitives/prefix-symbol';
import { Spinner } from '../primitives/spinner';
import { TextButton } from '../primitives/text-button';

const MAX_SUGGESTION_COUNT = 10;
// Breathing room between the suggestion list and the right edge of the
// container, subtracted when sizing the command/description columns.
const EDGE_MARGIN = 6;
// Horizontal gap between the command and description columns (Box `gap`).
const COLUMN_GAP = 2;
// Match the '@<partial path>' token immediately before the cursor, so picking
// a file replaces the token instead of appending to the half-typed query.
const FILE_TOKEN_PATTERN = /@[\w./_-]*$/;

interface SuggestionWindowState {
  values: Suggestion[];
  commandWidth: number;
}

export function InputSuggestions(): ReactNode {
  const {
    input: { value, offset },
    setInput,
    suggestions,
    setSuggestions,
    inputRequest,
  } = useInputArea();
  const [loading, startTransition] = useTransition();
  const containerRef = useRef<DOMElement>(null);
  const containerSize = useBoxMetrics(containerRef);
  const { agent } = useAgent();
  const [suggestionIndex, setSuggestionIndex] = useState(0);
  const maxWidth = containerSize.width - EDGE_MARGIN;

  // Any edit to the input resets the highlighted row back to the top. A new
  // suggestion list is recomputed from the input in the context, so keying this
  // off the input (rather than the list identity) keeps them in sync.
  useEffect(() => {
    setSuggestionIndex(0);
  }, [value, offset]);

  const handlePickSuggestion = useCallback(
    (type: SuggestionType, suggestion: string) => {
      switch (type) {
        case SuggestionType.FILE: {
          const beforeCursor = value.slice(0, offset);
          const afterCursor = value.slice(offset);
          const tokenStart = FILE_TOKEN_PATTERN.exec(beforeCursor)?.index ?? -1;
          const prefix =
            tokenStart >= 0 ? beforeCursor.slice(0, tokenStart) : beforeCursor;
          const insertion = `@${suggestion} `;

          setInput(() => ({
            value: prefix + insertion + afterCursor,
            offset: prefix.length + insertion.length,
          }));
          break;
        }
        case SuggestionType.COMMAND: {
          setInput({ value: '', offset: 0 });

          startTransition(async () => {
            await processCommand(suggestion, agent).catch(err => {
              emitMessage({
                type: MessageType.GENERIC,
                failure: true,
                content: `Failed to execute command '/${suggestion}':\n${String(err)}`,
              });
            });
          });

          break;
        }
      }
    },
    [agent, offset, setInput, value]
  );

  const pickHandler = (suggestion: Suggestion): Nullable<Fn> => {
    if (isNotNil(inputRequest) || suggestion.disabled || isNil(suggestions)) {
      return undefined;
    }

    const { type } = suggestions;
    return () => handlePickSuggestion(type, suggestion.value);
  };

  useKeyPress(({ key }) => {
    if (isNotNil(inputRequest) || !isNonEmptyArray(suggestions?.values)) return;

    const { values } = suggestions;
    const direction = key.upArrow ? -1 : key.downArrow ? 1 : 0;

    if (direction !== 0) {
      setSuggestionIndex(
        prev => (prev + values.length + direction) % values.length
      );

      return;
    }

    if (key.escape) {
      // Dismiss the list; it reappears when the input changes again.
      setSuggestions(undefined);
      return;
    }

    if (!key.tab && !key.return) return;

    const suggestion = values[suggestionIndex];
    if (isNil(suggestion) || suggestion.disabled) return;

    void handlePickSuggestion(suggestions.type, suggestion.value);
  });

  const state = useMemo<SuggestionWindowState | undefined>(() => {
    if (!isNonEmptyArray(suggestions?.values)) return undefined;

    const { values } = suggestions;

    return {
      values,
      commandWidth: Math.max(
        ...values.map(
          ({ value }) => ellipsize(value, maxWidth, Position.END).length
        )
      ),
    };
  }, [suggestions, maxWidth]);

  if (!state) return;

  if (loading) {
    return <Spinner />;
  }

  const { values, commandWidth } = state;

  return (
    <SelectionWindowList
      items={values}
      selectedIndex={suggestionIndex}
      windowSize={MAX_SUGGESTION_COUNT}
      containerRef={containerRef}
      onWheelStep={step => {
        if (isNotNil(inputRequest)) return;
        setSuggestionIndex(
          prev => (prev + values.length + step) % values.length
        );
      }}
    >
      {(suggestion, index) => (
        <SuggestionText
          selected={suggestionIndex === index}
          commandWidth={commandWidth}
          maxWidth={maxWidth}
          disabled={suggestion.disabled}
          disabledReason={suggestion.disabledReason}
          onPick={pickHandler(suggestion)}
        >
          {suggestion}
        </SuggestionText>
      )}
    </SelectionWindowList>
  );
}

interface SuggestionTextProps {
  children: Suggestion;
  selected: boolean;
  commandWidth: number;
  maxWidth: number;
  onPick?: Nullable<Fn>;
  disabled?: boolean;
  disabledReason?: string | undefined;
}

function SuggestionText({
  children: { value, description },
  selected,
  commandWidth,
  maxWidth,
  onPick,
  disabled,
  disabledReason,
}: SuggestionTextProps): ReactNode {
  const suggestion = ellipsize(value, maxWidth, Position.START).padEnd(
    commandWidth
  );
  const descriptionWidth = maxWidth - commandWidth - COLUMN_GAP;
  const color = disabled
    ? Color.DISABLED_FG
    : selected
      ? Color.PRIMARY_FG
      : Color.FG;

  return (
    <TextButton label={value} onPress={onPick}>
      <Box flexShrink={0} gap={COLUMN_GAP}>
        <PrefixSymbol active={selected} color={color} />
        <Text color={color}>{suggestion}</Text>
        {isNonEmptyString(description, true) && descriptionWidth > 0 && (
          <Text color={Color.DISABLED_FG} italic>
            {ellipsize(
              disabledReason ?? description,
              descriptionWidth,
              Position.END
            )}
          </Text>
        )}
      </Box>
    </TextButton>
  );
}

import {
  isNonEmptyArray,
  isNonEmptyString,
  type NonEmptyArray,
} from '@vxti/typed';
import { Box, Text, useInput, useWindowSize } from 'ink';
import { type ReactNode, useMemo, useState } from 'react';
import { BACKGROUND_COLOR } from '../../../lib/constants';
import {
  emitEvent,
  EventName,
  FREE_TEXT_INPUT_ID,
  type InputOption,
  type SelectedInputOptionResult,
  type UserInputRequest,
} from '../../../lib/events/events';
import { useInputArea } from '../../context/user-input-context';
import { useAgent } from '../../hooks';
import { parseMarkdown } from '../../terminal-markdown-renderer/markdown-renderer';

/**
 * Columns the parsed description may not use: the dialog renders it inside a
 * `borderStyle="round"` box, whose left and right border spend 2 of the
 * terminal's columns. Same semantic as `PARSE_WIDTH_RESERVE` in
 * chat-message-content.tsx — the width handed to `parseMarkdown` is the width
 * the rendered blocks may actually occupy — so the horizontal rules and tables
 * a description produces fit inside the box instead of overflowing it.
 */
const PARSE_WIDTH_BORDER_RESERVE = 2;

interface Props {
  request: UserInputRequest;
}

export function UserInputRequestDialog({
  request: {
    allowMultiple,
    allowTextInput,
    cancellable,
    options,
    title,
    channelId,
    description,
  },
}: Props): ReactNode {
  const { setInputRequest } = useInputArea();
  const { agent } = useAgent();
  const [userSelectedInputIndex, setUserSelectedInputIndex] = useState<number>(
    () =>
      Math.max(
        0,
        options.findIndex(option => option.disabled !== true)
      )
  );

  const [activeIndices, setActiveIndices] = useState<number[]>([]);
  const [textValue, setTextValue] = useState<string>('');

  // The optional free-text row lives right after the predefined options and is
  // navigated with the same highlight index.
  const rowCount = options.length + (allowTextInput ? 1 : 0);
  const isTextInputRow =
    allowTextInput === true && userSelectedInputIndex === options.length;

  const isDisabledRow = (index: number): boolean =>
    index < options.length && options[index]?.disabled === true;

  const stepHighlight = (from: number, step: 1 | -1): number => {
    let next = from;
    do {
      next = (next + step + rowCount) % rowCount;
    } while (isDisabledRow(next) && next !== from);
    return next;
  };

  const resetInputRequestState = () => {
    setInputRequest(undefined);
    setUserSelectedInputIndex(0);
    setActiveIndices([]);
    setTextValue('');
  };

  const submit = (response: NonEmptyArray<SelectedInputOptionResult>) => {
    emitEvent(EventName.INPUT_RESPONSE, response, channelId);
    resetInputRequestState();
  };

  // Dismisses without answering: the awaiting caller is settled as cancelled
  // and the agent's in-flight turn is interrupted.
  const cancelInputRequest = () => {
    emitEvent(EventName.INPUT_RESPONSE, [{ cancelled: true }], channelId);
    agent.cancelStreaming();
    resetInputRequestState();
  };

  useInput((char, key) => {
    if (key.escape && cancellable) {
      cancelInputRequest();
      return;
    }

    if (isTextInputRow) {
      if (key.upArrow) {
        setUserSelectedInputIndex(prev => stepHighlight(prev, -1));
        return;
      }
      if (key.downArrow) {
        setUserSelectedInputIndex(prev => stepHighlight(prev, 1));
        return;
      }
      if (key.return || key.tab) {
        if (isNonEmptyString(textValue)) {
          submit([{ value: FREE_TEXT_INPUT_ID, label: textValue }]);
        }
        return;
      }
      if (key.backspace || key.delete) {
        setTextValue(prev => prev.slice(0, Math.max(0, prev.length - 1)));
        return;
      }
      if (!key.ctrl && !key.meta && !key.escape && char.length === 1) {
        setTextValue(prev => prev + char);
      }
      return;
    }

    if (char === ' ') {
      if (isDisabledRow(userSelectedInputIndex)) return;

      setActiveIndices(indices => {
        // If selected,
        if (indices.some(selectedIdx => selectedIdx === userSelectedInputIndex))
          // Clear from selection
          return indices.filter(idx => idx !== userSelectedInputIndex);

        // If multiselect is disabled and we already have a selection
        // (and it's not the current one), exit
        if (indices.length > 0 && !allowMultiple) {
          return [userSelectedInputIndex];
        }

        // Otherwise append
        return [...indices, userSelectedInputIndex];
      });
      return;
    }

    if (key.upArrow) {
      setUserSelectedInputIndex(prev => stepHighlight(prev, -1));
      return;
    }
    if (key.downArrow) {
      setUserSelectedInputIndex(prev => stepHighlight(prev, 1));
      return;
    }
    if (key.return || key.tab) {
      const requested = isNonEmptyArray(activeIndices)
        ? activeIndices
        : [userSelectedInputIndex];
      const selectable = requested.filter(idx => !isDisabledRow(idx));
      if (!isNonEmptyArray(selectable)) return;
      submit(
        selectable.map(
          idx => options[idx]
        ) as NonEmptyArray<SelectedInputOptionResult>
      );
    }
  });

  const { columns } = useWindowSize();
  const mdDescription = useMemo(() => {
    if (!isNonEmptyString(description)) return;

    const md = parseMarkdown(description, columns - PARSE_WIDTH_BORDER_RESERVE);

    return md.split('\n').slice(0, 5).join('\n');
  }, [description, columns]);

  return (
    <Box
      width="100%"
      flexDirection="column"
      flexShrink={0}
      paddingBottom={2}
      paddingTop={1}
      paddingX={1}
      backgroundColor="#111111"
      borderLeft={false}
      borderRight={false}
      borderStyle="round"
      borderColor="gray"
      borderBackgroundColor={BACKGROUND_COLOR}
      borderDimColor
    >
      <Box flexDirection="column">
        {isNonEmptyString(title) && (
          <Text bold color="whiteBright">
            {title}
          </Text>
        )}
        {isNonEmptyString(mdDescription) && (
          <Text color="white">{mdDescription}</Text>
        )}
      </Box>
      <Box marginTop={1} marginLeft={1} flexDirection="column">
        <Text italic color="gray">
          {(allowTextInput
            ? 'Press space to select one, enter to submit, or highlight the input row to type your own'
            : 'Press space to select one and enter to submit') +
            (cancellable ? ', esc to cancel' : '')}
        </Text>
        {options.map((option, i) => (
          <InputOption
            key={i}
            selected={activeIndices.includes(i)}
            highlighted={userSelectedInputIndex === i}
            label={option.label}
            disabledReason={option.disabledReason}
          />
        ))}
        {allowTextInput && (
          <InputOption
            selected={false}
            highlighted={isTextInputRow}
            disabledReason={undefined}
            label={
              isNonEmptyString(textValue)
                ? `❯ ${textValue}`
                : '❯ Type your own input…'
            }
          />
        )}
      </Box>
    </Box>
  );
}

interface InputOptionProps {
  highlighted: boolean;
  selected: boolean;
  label: string;
  disabledReason?: string;
}

function InputOption({
  highlighted,
  selected,
  label,
  disabledReason,
}: InputOptionProps) {
  const disabled = isNonEmptyString(disabledReason);

  return (
    <Box>
      <Text color={disabled ? 'gray' : selected ? 'redBright' : 'white'}>
        {selected ? '◉' : '◯'}{' '}
      </Text>
      <Text
        color={disabled ? 'gray' : highlighted ? 'red' : 'white'}
        underline={highlighted && !disabled}
        italic={highlighted && !disabled}
      >
        {label}
        {disabled && (
          <Text color="gray" dimColor>
            {' '}
            — {disabledReason}
          </Text>
        )}
      </Text>
    </Box>
  );
}

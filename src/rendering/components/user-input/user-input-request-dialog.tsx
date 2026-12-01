import {
  isNonEmptyArray,
  isNonEmptyString,
  type NonEmptyArray,
} from '@vxti/typed';
import { Box, Text, useWindowSize } from 'ink';
import { type ReactNode, useCallback, useMemo, useState } from 'react';
import { Color, LIST_ITEM_SELECTED_SYMBOL } from '../../../lib/constants';
import {
  emitEvent,
  EventName,
  FREE_TEXT_INPUT_ID,
  type InputOption,
  type SelectedInputOptionResult,
} from '../../../lib/events/events';
import { type Fn } from '../../../lib/input/suggestions';
import { exitApp } from '../../../lib/state';
import { useInputArea } from '../../context/user-input-context';
import { useKeyPress } from '../../context/input-event-context';
import { useInputRequest } from '../../context/user-input-request-context';
import { useAgent } from '../../hooks';
import { parseMarkdown } from '../../terminal-markdown-renderer/markdown-renderer';
import { DotSeparator } from '../primitives/separator';
import { TextButton } from '../primitives/text-button';

/**
 * Columns the parsed description may not use: the dialog renders it inside a
 * `borderStyle="round"` box, whose left and right border spend 2 of the
 * terminal's columns. Same semantic as `PARSE_WIDTH_RESERVE` in
 * chat-message-content.tsx — the width handed to `parseMarkdown` is the width
 * the rendered blocks may actually occupy — so the horizontal rules and tables
 * a description produces fit inside the box instead of overflowing it.
 */
const PARSE_WIDTH_BORDER_RESERVE = 2;

export function UserInputRequestDialog(): ReactNode {
  const { agent } = useAgent();
  const { setInputRequest } = useInputArea();
  const { allowMultiple, allowTextInput, cancellable, options, channelId } =
    useInputRequest();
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

  const isDisabledRow = useCallback(
    (index: number): boolean =>
      index < options.length && options[index]?.disabled === true,
    [options]
  );

  const stepHighlight = useCallback(
    (from: number, step: 1 | -1): number => {
      let next = from;
      do {
        next = (next + step + rowCount) % rowCount;
      } while (isDisabledRow(next) && next !== from);
      return next;
    },
    [isDisabledRow, rowCount]
  );

  const resetInputRequestState = useCallback(() => {
    setInputRequest(undefined);
    setUserSelectedInputIndex(0);
    setActiveIndices([]);
    setTextValue('');
  }, [setInputRequest]);

  const submit = useCallback(
    (response: NonEmptyArray<SelectedInputOptionResult>) => {
      emitEvent(EventName.INPUT_RESPONSE, response, channelId);
      resetInputRequestState();
    },
    [channelId, resetInputRequestState]
  );

  // Dismisses without answering: the awaiting caller is settled as cancelled
  // and the agent's in-flight turn is interrupted.
  const cancelInputRequest = useCallback(() => {
    emitEvent(EventName.INPUT_RESPONSE, [{ cancelled: true }], channelId);
    agent.cancelStreaming();
    resetInputRequestState();
  }, [agent, channelId, resetInputRequestState]);

  const handleSubmit = useCallback(() => {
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
  }, [activeIndices, isDisabledRow, options, submit, userSelectedInputIndex]);

  const handleSelectCurrentRow = useCallback(() => {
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
  }, [allowMultiple, isDisabledRow, userSelectedInputIndex]);

  useKeyPress(({ char, key }) => {
    if (key.ctrl && char === 'c') {
      exitApp();
      return;
    }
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
      handleSelectCurrentRow();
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
      handleSubmit();
    }
  });

  return (
    <Box
      width="100%"
      flexDirection="column"
      flexShrink={0}
      paddingY={1}
      paddingX={1}
      borderLeft={false}
      borderRight={false}
      borderStyle="round"
      borderColor={Color.BORDER_FG}
      backgroundColor={Color.BG}
      borderBackgroundColor={Color.BG}
      borderDimColor
    >
      <Heading />
      <OptionList
        activeIndices={activeIndices}
        userSelectedInputIndex={userSelectedInputIndex}
        textValue={textValue}
        isTextInputRow={isTextInputRow}
      />
      <ActionBar
        cancelInputRequest={cancelInputRequest}
        handleSelectCurrentRow={handleSelectCurrentRow}
        handleSubmit={handleSubmit}
      />
    </Box>
  );
}

function Heading() {
  const { title, description } = useInputRequest();
  const { columns } = useWindowSize();

  const mdDescription = useMemo(() => {
    if (!isNonEmptyString(description)) return;

    const md = parseMarkdown(description, columns - PARSE_WIDTH_BORDER_RESERVE);

    return md.split('\n').slice(0, 5).join('\n');
  }, [description, columns]);

  return (
    <Box flexDirection="column">
      {isNonEmptyString(title) && (
        <Text bold color="whiteBright">
          {title}
        </Text>
      )}
      {isNonEmptyString(mdDescription) && (
        <Text color={Color.FG}>{mdDescription}</Text>
      )}
    </Box>
  );
}

function OptionList({
  activeIndices,
  userSelectedInputIndex,
  textValue,
  isTextInputRow,
}: {
  activeIndices: number[];
  userSelectedInputIndex: number;
  textValue: string;
  isTextInputRow: boolean;
}) {
  const { allowTextInput, options, cancellable } = useInputRequest();

  return (
    <Box marginTop={1} marginLeft={1} flexDirection="column">
      <Text italic color={Color.DISABLED_FG}>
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
          label={
            isNonEmptyString(textValue)
              ? `❯ ${textValue}`
              : '❯ Type your own input…'
          }
        />
      )}
    </Box>
  );
}

function ActionBar({
  cancelInputRequest,
  handleSelectCurrentRow,
  handleSubmit,
}: {
  cancelInputRequest: Fn;
  handleSelectCurrentRow: Fn;
  handleSubmit: Fn;
}) {
  const { allowMultiple, cancellable } = useInputRequest();
  return (
    <Box gap={1} paddingTop={1} paddingX={1}>
      {cancellable && (
        <>
          <TextButton label="Cancel" onPress={cancelInputRequest} />
          <DotSeparator />
        </>
      )}
      {allowMultiple && (
        <>
          <TextButton label="Select" onPress={handleSelectCurrentRow} />
          <DotSeparator />
        </>
      )}
      <TextButton
        label={`${allowMultiple ? 'Submit selection' : 'Select'} ↵`}
        onPress={handleSubmit}
      />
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
  const { allowMultiple } = useInputRequest();
  const disabled = isNonEmptyString(disabledReason);

  const prefixSymbol = allowMultiple
    ? selected
      ? '◉'
      : '◯'
    : highlighted
      ? LIST_ITEM_SELECTED_SYMBOL
      : ' ';

  return (
    <Box gap={1}>
      <Text
        color={
          disabled
            ? Color.DISABLED_FG
            : (!allowMultiple && highlighted) || selected
              ? Color.PRIMARY_FG
              : Color.FG
        }
      >
        {prefixSymbol}
      </Text>
      <Text
        color={
          disabled
            ? Color.DISABLED_FG
            : highlighted
              ? Color.PRIMARY_FG
              : Color.FG
        }
        underline={highlighted && !disabled}
      >
        {label}
      </Text>
      {disabled && (
        <Text color={Color.DISABLED_FG} dimColor>
          — {disabledReason}
        </Text>
      )}
    </Box>
  );
}

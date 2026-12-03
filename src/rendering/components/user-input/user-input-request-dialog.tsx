import type { Fn } from '../../../lib/types/types';
import {
  isNonEmptyArray,
  isNonEmptyString,
  type NonEmptyArray,
} from '@vxti/typed';
import { Box, Text, useWindowSize } from 'ink';
import { type ReactNode, useCallback, useMemo, useState } from 'react';
import { LIST_ITEM_SELECTED_SYMBOL } from '../../../lib/constants';
import {
  emitEvent,
  EventName,
  FREE_TEXT_INPUT_ID,
  type InputOption,
  type SelectedInputOptionResult,
} from '../../../lib/events/events';
import { exitApp } from '../../../lib/state';
import { Color } from '../../../lib/ui/colors';
import { useInputArea } from '../../context/user-input-context';
import { useInputRequest } from '../../context/user-input-request-context';
import { useKeyPress } from '../../hooks';
import { parseMarkdown } from '../../terminal-markdown-renderer/markdown-renderer';
import { Button, useButtonState } from '../primitives/button';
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
  const { setInputRequest } = useInputArea();
  const {
    request: { allowMultiple, allowTextInput, cancellable, options, channelId },
    setTextInput,
    textInput,
    hasTextAreaSelected,
    activeIndices,
    setActiveIndices,
  } = useInputRequest();
  const [userSelectedInputIndex, setUserSelectedInputIndex] = useState<number>(
    () =>
      Math.max(
        0,
        options.findIndex(option => option.disabled !== true)
      )
  );

  // The optional free-text row lives right after the predefined options and is
  // navigated with the same highlight index.
  const rowCount = options.length + (allowTextInput ? 1 : 0);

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
    setActiveIndices(new Map<number, boolean>());
    setTextInput('');
  }, [setActiveIndices, setInputRequest, setTextInput]);

  const submit = useCallback(
    (response: NonEmptyArray<SelectedInputOptionResult>) => {
      emitEvent(EventName.INPUT_RESPONSE, response, channelId);
      resetInputRequestState();
    },
    [channelId, resetInputRequestState]
  );

  // Dismisses without answering: the awaiting caller is settled as cancelled.
  // Interrupting the agent is the caller's decision — e.g. the prompt tool
  // cancels streaming when its request is dismissed — not the dialog's.
  const cancelInputRequest = useCallback(() => {
    emitEvent(EventName.INPUT_RESPONSE, [{ cancelled: true }], channelId);
    resetInputRequestState();
  }, [channelId, resetInputRequestState]);

  const handleSubmit = useCallback(() => {
    const selectedIndices = [...activeIndices.entries()]
      .filter(([, active]) => active)
      .map(([idx]) => idx);
    const requested = isNonEmptyArray(selectedIndices)
      ? selectedIndices
      : [userSelectedInputIndex];
    const selectable = requested.filter(idx => !isDisabledRow(idx));
    if (!isNonEmptyArray(selectable)) return;
    submit(
      selectable.map(
        idx => options[idx]
      ) as NonEmptyArray<SelectedInputOptionResult>
    );
  }, [activeIndices, isDisabledRow, options, submit, userSelectedInputIndex]);

  // Toggles the selection of one row; shared by the space key (which targets
  // the highlighted row) and mouse clicks on a row (which target that row).
  // In single-select mode the highlighted row *is* the selection, so selecting
  // there only moves the highlight and never writes an option entry into the
  // map — a lingering entry would make Enter submit a stale clicked row
  // instead of the highlighted one. The free-text row still toggles in the
  // map: that entry is what flips the dialog into text-input mode.
  const toggleRowSelection = useCallback(
    (index: number) => {
      if (isDisabledRow(index)) return;

      if (!allowMultiple && index < options.length) {
        setUserSelectedInputIndex(index);
        setActiveIndices(prev => (prev.size === 0 ? prev : new Map()));
        return;
      }

      setActiveIndices(prev => {
        if (prev.get(index)) {
          const next = new Map(prev);
          next.delete(index);
          return next;
        }
        return new Map(prev).set(index, true);
      });
    },
    [
      allowMultiple,
      isDisabledRow,
      options.length,
      setActiveIndices,
      setUserSelectedInputIndex,
    ]
  );

  // Mouse idiom for single-select: clicking the already-selected row confirms
  // it, radio-button style. Clicking any other row just selects it.
  const handleRowClick = useCallback(
    (index: number) => {
      if (isDisabledRow(index)) return;
      if (
        !allowMultiple &&
        index < options.length &&
        index === userSelectedInputIndex
      ) {
        handleSubmit();
        return;
      }
      toggleRowSelection(index);
    },
    [
      allowMultiple,
      handleSubmit,
      isDisabledRow,
      options.length,
      toggleRowSelection,
      userSelectedInputIndex,
    ]
  );

  useKeyPress(({ char, key }) => {
    if (key.ctrl && char === 'c') {
      exitApp();
      return;
    }
    if (key.escape && cancellable) {
      cancelInputRequest();
      return;
    }

    if (hasTextAreaSelected) {
      if (key.upArrow) {
        setUserSelectedInputIndex(prev => stepHighlight(prev, -1));
        return;
      }
      if (key.downArrow) {
        setUserSelectedInputIndex(prev => stepHighlight(prev, 1));
        return;
      }
      if (key.return || key.tab) {
        if (isNonEmptyString(textInput)) {
          submit([{ value: FREE_TEXT_INPUT_ID, label: textInput }]);
        }
        return;
      }
      if (key.backspace || key.delete) {
        setTextInput(prev => prev.slice(0, Math.max(0, prev.length - 1)));
        return;
      }
      if (!key.ctrl && !key.meta && !key.escape && char.length === 1) {
        setTextInput(prev => prev + char);
      }
      return;
    }

    if (char === ' ') {
      toggleRowSelection(userSelectedInputIndex);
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
        highlightingIndex={userSelectedInputIndex}
        onToggleRow={handleRowClick}
      />
      <ActionBar
        cancelInputRequest={cancelInputRequest}
        handleSelectCurrentRow={() =>
          toggleRowSelection(userSelectedInputIndex)
        }
        handleSubmit={handleSubmit}
      />
    </Box>
  );
}

function Heading() {
  const {
    request: { title, description },
  } = useInputRequest();
  const { columns } = useWindowSize();

  const mdDescription = useMemo(() => {
    if (!isNonEmptyString(description)) return;

    const md = parseMarkdown(description, columns - PARSE_WIDTH_BORDER_RESERVE);

    return md.split('\n').slice(0, 5).join('\n');
  }, [description, columns]);

  return (
    <Box flexDirection="column">
      {isNonEmptyString(title) && (
        <Text bold color={Color.FG}>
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
  highlightingIndex,
  onToggleRow,
}: {
  highlightingIndex: number;
  onToggleRow: (index: number) => void;
}) {
  const {
    request: { allowTextInput, options, cancellable },
  } = useInputRequest();

  return (
    <Box marginTop={1} marginLeft={1} flexDirection="column">
      <Text italic color={Color.DISABLED_FG}>
        {(allowTextInput
          ? 'Press space to select one, enter to submit, or highlight the input row to type your own'
          : 'Press space to select one and enter to submit') +
          (cancellable ? ', esc to cancel' : '')}
      </Text>
      {options.map((option, i) => (
        <InputOptionRow
          key={i}
          idx={i}
          option={option}
          highlightingIndex={highlightingIndex}
          onToggleRow={onToggleRow}
        />
      ))}
      <TextInputRow />
    </Box>
  );
}

function TextInputRow() {
  const {
    request: { allowTextInput },
    textInput,
    hasTextAreaSelected,
  } = useInputRequest();
  if (!allowTextInput) return;

  return (
    <InputOption
      selected={false}
      highlighted={hasTextAreaSelected}
      label={
        isNonEmptyString(textInput)
          ? `❯ ${textInput}`
          : '❯ Type your own input…'
      }
    />
  );
}

function InputOptionRow({
  option,
  highlightingIndex,
  idx,
  onToggleRow,
}: {
  option: InputOption;
  highlightingIndex: number;
  idx: number;
  onToggleRow: (index: number) => void;
}) {
  const { activeIndices } = useInputRequest();
  const { ref, hovering } = useButtonState();
  const selected = activeIndices.get(idx) ?? false;

  return (
    <Button
      ref={ref}
      backgroundColor={hovering ? Color.HOVER_BG : Color.BG}
      onMousePress={() => onToggleRow(idx)}
    >
      <InputOption
        selected={selected}
        highlighted={highlightingIndex === idx}
        label={option.label}
        disabledReason={option.disabledReason}
      />
    </Button>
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
  const {
    request: { allowMultiple, cancellable },
  } = useInputRequest();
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
  const {
    request: { allowMultiple },
  } = useInputRequest();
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

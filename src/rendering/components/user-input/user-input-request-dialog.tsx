import type { Fn } from '../../../lib/types/types';
import { isNonEmptyString, type NonEmptyArray } from '@vxti/typed';
import { Box, type DOMElement, Text, useBoxMetrics, useWindowSize } from 'ink';
import { type ReactNode, useCallback, useMemo, useRef, useState } from 'react';
import { LIST_ITEM_SELECTED_SYMBOL } from '../../../lib/constants';
import {
  emitEvent,
  EventName,
  type InputOption,
  type SelectedInputOptionResult,
} from '../../../lib/events/events';
import { exitApp } from '../../../lib/state';
import { Color } from '../../../lib/ui/colors';
import { useInputArea } from '../../context/user-input-context';
import { useInputRequest } from '../../context/user-input-request-context';
import { useKeyPress } from '../../hooks';
import { parseMarkdown } from '../../terminal-markdown-renderer/markdown-renderer';
import {
  handleDialogKeyPress,
  nextSelectableRowIndex,
} from './handle-dialog-keypress';
import {
  isDisabledRow,
  resolveDialogSelection,
} from './resolve-dialog-selection';
import { Button, useButtonState } from '../primitives/button';
import { SelectionWindowList } from '../primitives/selection-window-list';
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
const MIN_OPTION_ROWS = 6;
const MAX_OPTION_ROWS = 14;
const FIXED_DIALOG_ROWS = 12;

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
  const headingRef = useRef<DOMElement>(null);
  const headingMetrics = useBoxMetrics(headingRef);
  const { rows } = useWindowSize();
  const visibleRows = optionRowsForViewport(rows, headingMetrics.height);

  // Wheel scrolling steps the highlighted row like the arrow keys do,
  // including the wrap-around and the skip over disabled rows.
  const stepHighlight = useCallback(
    (step: 1 | -1) => {
      const rowCount = options.length + (allowTextInput ? 1 : 0);
      setUserSelectedInputIndex(prev =>
        nextSelectableRowIndex(
          prev,
          step,
          rowCount,
          index => !isDisabledRow(index, options)
        )
      );
    },
    [allowTextInput, options]
  );

  // The optional free-text row lives right after the predefined options and is
  // navigated with the same highlight index.
  const textRowIndex = allowTextInput ? options.length : -1;

  const ensureTextAreaSelected = useCallback(() => {
    setActiveIndices(prev =>
      prev.get(textRowIndex) ? prev : new Map(prev).set(textRowIndex, true)
    );
  }, [setActiveIndices, textRowIndex]);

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
    const response = resolveDialogSelection({
      options,
      allowTextInput,
      activeIndices,
      highlightedIndex: userSelectedInputIndex,
      textInput,
    });
    if (!response.hasValue()) return;
    submit(response.value());
  }, [
    activeIndices,
    allowTextInput,
    options,
    submit,
    textInput,
    userSelectedInputIndex,
  ]);

  // Toggles the selection of one row; shared by the space key (which targets
  // the highlighted row) and mouse clicks on a row (which target that row).
  // In single-select mode the highlighted row *is* the selection, so selecting
  // there only moves the highlight and never writes an option entry into the
  // map — a lingering entry would make Enter submit a stale clicked row
  // instead of the highlighted one. The free-text row still toggles in the
  // map: that entry is what flips the dialog into text-input mode.
  const toggleRowSelection = useCallback(
    (index: number) => {
      if (isDisabledRow(index, options)) return;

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
    [allowMultiple, options, setActiveIndices, setUserSelectedInputIndex]
  );

  // Mouse idiom for single-select: clicking the already-selected row confirms
  // it, radio-button style. Clicking any other row just selects it.
  const handleRowClick = useCallback(
    (index: number) => {
      if (isDisabledRow(index, options)) return;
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
      options,
      toggleRowSelection,
      userSelectedInputIndex,
    ]
  );

  useKeyPress(event => {
    const action = handleDialogKeyPress(event, {
      options,
      cancellable,
      allowTextInput,
      highlightedIndex: userSelectedInputIndex,
      textAreaSelected: hasTextAreaSelected,
      textInput,
    });
    switch (action.type) {
      case 'exit':
        exitApp();
        return;
      case 'cancel':
        cancelInputRequest();
        return;
      case 'submit':
        handleSubmit();
        return;
      case 'move-highlight':
        setUserSelectedInputIndex(action.to);
        return;
      case 'toggle-row':
        toggleRowSelection(action.index);
        return;
      case 'append-text':
        ensureTextAreaSelected();
        setTextInput(prev => prev + action.char);
        return;
      case 'delete-last-char':
        setTextInput(prev => prev.slice(0, -1));
        return;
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
      <Box flexDirection="column" ref={headingRef}>
        <Heading />
      </Box>
      <OptionList
        highlightingIndex={userSelectedInputIndex}
        onToggleRow={handleRowClick}
        onWheelStep={stepHighlight}
        windowSize={visibleRows}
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

/**
 * Visible option rows for a given viewport: whatever the terminal has left
 * after the dialog's fixed chrome and its heading, clamped between the minimum
 * (always shown, even on cramped terminals) and the maximum.
 */
export function optionRowsForViewport(
  viewportRows: number,
  headingRows: number
): number {
  const availableRows = viewportRows - FIXED_DIALOG_ROWS - headingRows;

  return Math.min(MAX_OPTION_ROWS, Math.max(MIN_OPTION_ROWS, availableRows));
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

type DialogRow =
  | { kind: 'option'; option: InputOption }
  | { kind: 'text-input' };

function OptionList({
  highlightingIndex,
  onToggleRow,
  onWheelStep,
  windowSize,
}: {
  highlightingIndex: number;
  onToggleRow: (index: number) => void;
  onWheelStep: (step: 1 | -1) => void;
  windowSize: number;
}) {
  const {
    request: { allowTextInput, options, cancellable },
  } = useInputRequest();

  const rows: readonly DialogRow[] = useMemo(() => {
    if (allowTextInput) {
      return [
        ...options.map((option): DialogRow => ({ kind: 'option', option })),
        { kind: 'text-input' },
      ];
    }

    return options.map((option): DialogRow => ({ kind: 'option', option }));
  }, [allowTextInput, options]);

  return (
    <Box marginTop={1} marginLeft={1} flexDirection="column" flexShrink={0}>
      <Text italic color={Color.DISABLED_FG}>
        {(allowTextInput
          ? 'Press space to select one, enter to submit, or highlight the input row to type your own'
          : 'Press space to select one and enter to submit') +
          (cancellable ? ', esc to cancel' : '')}
      </Text>
      <SelectionWindowList
        items={rows}
        selectedIndex={highlightingIndex}
        windowSize={windowSize}
        onWheelStep={onWheelStep}
      >
        {(row, index) => (
          <SelectionRow
            row={row}
            highlightingIndex={highlightingIndex}
            index={index}
            onToggleRow={onToggleRow}
          />
        )}
      </SelectionWindowList>
    </Box>
  );
}

function SelectionRow({
  row,
  highlightingIndex,
  index,
  onToggleRow,
}: {
  row: DialogRow;
  highlightingIndex: number;
  index: number;
  onToggleRow: Fn<[number]>;
}) {
  if (row.kind === 'text-input') {
    return <TextInputRow highlightingIndex={highlightingIndex} />;
  }
  return (
    <InputOptionRow
      idx={index}
      option={row.option}
      highlightingIndex={highlightingIndex}
      onToggleRow={onToggleRow}
    />
  );
}

function TextInputRow({ highlightingIndex }: { highlightingIndex: number }) {
  const {
    request: { allowTextInput, options },
    textInput,
  } = useInputRequest();
  if (!allowTextInput) return;

  return (
    <InputOption
      selected={false}
      highlighted={highlightingIndex === options.length}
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

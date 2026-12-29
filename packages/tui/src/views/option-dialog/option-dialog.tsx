import { type Fn, Color, filterByLabelMatch } from '@eccentric-agent/utils';
import {
  isEmptyArray,
  isNonEmptyString,
  type NonEmptyArray,
} from '@vxti/typed';
import { Box, type DOMElement, Text, useBoxMetrics, useWindowSize } from 'ink';
import { type ReactNode, useCallback, useMemo, useRef, useState } from 'react';
import {
  LIST_ITEM_CHECKED_SYMBOL,
  LIST_ITEM_SELECTED_SYMBOL,
  LIST_ITEM_UNCHECKED_SYMBOL,
} from '../../constants';
import {
  emitEvent,
  EventName,
  type InputOption,
  type SelectedInputOptionResult,
} from '@eccentric-agent/core';
import { exitApp } from '../../state';
import {
  Button,
  useButtonState,
  SelectionWindowList,
  DotSeparator,
  TextButton,
  InputField,
} from '../../components/primitives';
import { useInputArea } from '../../context/user-input-context';
import { useInputRequest } from '../../context/user-input-request-context';
import { useKeyPress } from '../../hooks';
import { parseMarkdown } from '../../terminal-markdown-renderer/markdown-renderer';
import {
  getDialogRowCount,
  getFirstSelectableIndex,
  getVisibleOptionRowCount,
  isDisabledRow,
  resolveDialogSelection,
} from './common';
import {
  handleDialogKeyPress,
  nextSelectableRowIndex,
} from './handle-dialog-keypress';

/**
 * Columns the parsed description may not use: the dialog renders it inside a
 * `borderStyle="round"` box, whose left and right border spend 2 of the
 * terminal's columns. Same semantic as `PARSE_WIDTH_RESERVE` in
 * chat-message-content.tsx — the width handed to `parseMarkdown` is the width
 * the rendered blocks may actually occupy — so the horizontal rules and tables
 * a description produces fit inside the box instead of overflowing it.
 */
const PARSE_WIDTH_BORDER_RESERVE = 2;
const MAX_DESCRIPTION_LINES = 5;
const SEARCH_RESERVED_ROWS = 2; // The search input row costs one marginTop plus one row of terminal lines.

export function InputRequestDialog(): ReactNode {
  const { setInputRequest } = useInputArea();
  const {
    request: {
      allowMultiple,
      allowTextInput,
      cancellable,
      options,
      channelId,
      sessionId,
      search,
    },
    setTextInput,
    setTextInputOffset,
    textInput,
    activeIndices,
    setActiveIndices,
  } = useInputRequest();
  const [highlightedIndex, setHighlightedIndex] = useState<number>(() =>
    getFirstSelectableIndex(options)
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [searchOffset, setSearchOffset] = useState(0);
  const headingRef = useRef<DOMElement>(null);
  const headingMetrics = useBoxMetrics(headingRef);
  const { rows } = useWindowSize();
  const visibleOptions = useMemo(
    () =>
      search
        ? filterByLabelMatch(options, option => option.label, searchQuery)
        : options,
    [options, search, searchQuery]
  );
  // In search mode the free-text row is hidden and unreachable — typing goes
  // to the search field.
  const editableRows = allowTextInput === true && !search;
  const visibleRows = getVisibleOptionRowCount(
    rows,
    headingMetrics.height,
    search ? SEARCH_RESERVED_ROWS : 0
  );

  // Wheel scrolling steps the highlighted row like the arrow keys do,
  // including the wrap-around and the skip over disabled rows.
  const stepHighlight = useCallback(
    (step: 1 | -1) => {
      const rowCount = getDialogRowCount(visibleOptions.length, editableRows);
      setHighlightedIndex(prev =>
        nextSelectableRowIndex(
          prev,
          step,
          rowCount,
          index => !isDisabledRow(index, visibleOptions)
        )
      );
    },
    [editableRows, visibleOptions]
  );

  // The optional free-text row lives right after the predefined options and is
  // navigated with the same highlight index.
  const textRowIndex = editableRows ? visibleOptions.length : -1;

  const handleSearchChange = useCallback(
    (value: string, offset: number) => {
      setSearchQuery(value);
      setSearchOffset(offset);
      // Filtering shifts visible row indices, so row toggles cannot survive it.
      setActiveIndices(new Map<number, boolean>());
      setHighlightedIndex(
        getFirstSelectableIndex(
          filterByLabelMatch(options, option => option.label, value)
        )
      );
    },
    [options, setActiveIndices]
  );

  const resetInputRequestState = useCallback(() => {
    setInputRequest(undefined);
    setHighlightedIndex(0);
    setActiveIndices(new Map<number, boolean>());
    setTextInput('');
    setTextInputOffset(0);
  }, [setActiveIndices, setInputRequest, setTextInput, setTextInputOffset]);

  const submit = useCallback(
    (response: NonEmptyArray<SelectedInputOptionResult>) => {
      // The response echoes the request's session so core matches it back to
      // the session that asked.
      emitEvent(EventName.INPUT_RESPONSE, response, channelId, sessionId);
      resetInputRequestState();
    },
    [channelId, sessionId, resetInputRequestState]
  );

  // Dismisses without answering: the awaiting caller is settled as cancelled.
  // Interrupting the agent is the caller's decision — e.g. the prompt tool
  // cancels streaming when its request is dismissed — not the dialog's.
  const cancelInputRequest = useCallback(() => {
    emitEvent(
      EventName.INPUT_RESPONSE,
      [{ cancelled: true }],
      channelId,
      sessionId
    );
    resetInputRequestState();
  }, [channelId, sessionId, resetInputRequestState]);

  const handleSubmit = useCallback(() => {
    const response = resolveDialogSelection({
      options: visibleOptions,
      allowTextInput: editableRows,
      activeIndices,
      highlightedIndex,
      textInput,
    });
    if (!response.hasValue()) return;
    submit(response.value());
  }, [
    activeIndices,
    editableRows,
    submit,
    textInput,
    highlightedIndex,
    visibleOptions,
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
      if (isDisabledRow(index, visibleOptions)) return;

      if (!allowMultiple && index < visibleOptions.length) {
        setHighlightedIndex(index);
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
    [allowMultiple, setActiveIndices, setHighlightedIndex, visibleOptions]
  );

  // Mouse idiom for single-select: clicking the already-selected row confirms
  // it, radio-button style. Clicking any other row just selects it.
  const handleRowClick = useCallback(
    (index: number) => {
      if (isDisabledRow(index, visibleOptions)) return;
      if (
        !allowMultiple &&
        index < visibleOptions.length &&
        index === highlightedIndex
      ) {
        handleSubmit();
        return;
      }
      toggleRowSelection(index);
    },
    [
      allowMultiple,
      handleSubmit,
      toggleRowSelection,
      highlightedIndex,
      visibleOptions,
    ]
  );

  useKeyPress(event => {
    const action = handleDialogKeyPress(event, {
      options: visibleOptions,
      cancellable,
      allowTextInput: editableRows,
      search,
      highlightedIndex,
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
        setHighlightedIndex(action.to);
        return;
      case 'toggle-row':
        toggleRowSelection(action.index);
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
      {search && (
        <Box marginTop={1} marginLeft={1}>
          <InputField
            value={searchQuery}
            offset={searchOffset}
            onChange={handleSearchChange}
            placeholder="Type to filter…"
          />
        </Box>
      )}
      <OptionList
        options={visibleOptions}
        highlightedIndex={highlightedIndex}
        editableRows={editableRows}
        textRowIndex={textRowIndex}
        onToggleRow={handleRowClick}
        onWheelStep={stepHighlight}
        windowSize={visibleRows}
      />
      <ActionBar
        onCancel={cancelInputRequest}
        onSelectRow={() => toggleRowSelection(highlightedIndex)}
        onSubmit={handleSubmit}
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

    return md.split('\n').slice(0, MAX_DESCRIPTION_LINES).join('\n');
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
  options,
  highlightedIndex,
  editableRows,
  textRowIndex,
  onToggleRow,
  onWheelStep,
  windowSize,
}: {
  options: InputOption[];
  highlightedIndex: number;
  editableRows: boolean;
  textRowIndex: number;
  onToggleRow: (index: number) => void;
  onWheelStep: (step: 1 | -1) => void;
  windowSize: number;
}) {
  const {
    request: { cancellable, search },
  } = useInputRequest();

  const rows: readonly DialogRow[] = useMemo(() => {
    if (editableRows) {
      return [
        ...options.map((option): DialogRow => ({ kind: 'option', option })),
        { kind: 'text-input' },
      ];
    }

    return options.map((option): DialogRow => ({ kind: 'option', option }));
  }, [options, editableRows]);

  return (
    <Box marginTop={1} marginLeft={1} flexDirection="column" flexShrink={0}>
      <Text italic color={Color.DISABLED_FG}>
        {getHintText(search, editableRows) +
          (cancellable ? ', esc to cancel' : '')}
      </Text>
      {search && isEmptyArray(options) && (
        <Text color={Color.DISABLED_FG}>No matches</Text>
      )}
      <SelectionWindowList
        items={rows}
        selectedIndex={highlightedIndex}
        windowSize={windowSize}
        onWheelStep={onWheelStep}
      >
        {(row, index) => (
          <SelectionRow
            row={row}
            highlightedIndex={highlightedIndex}
            index={index}
            textRowIndex={textRowIndex}
            onToggleRow={onToggleRow}
          />
        )}
      </SelectionWindowList>
    </Box>
  );
}

function getHintText(
  search: boolean | undefined,
  editableRows: boolean | undefined
): string {
  if (search) return 'Type to filter, arrow keys to navigate, enter to submit';
  return editableRows
    ? 'Press space to select one, enter to submit, or highlight the input row to type your own'
    : 'Press space to select one and enter to submit';
}

function SelectionRow({
  row,
  highlightedIndex,
  index,
  textRowIndex,
  onToggleRow,
}: {
  row: DialogRow;
  highlightedIndex: number;
  index: number;
  textRowIndex: number;
  onToggleRow: Fn<[rowIndex: number]>;
}) {
  if (row.kind === 'text-input') {
    return (
      <TextInputRow
        highlightedIndex={highlightedIndex}
        textRowIndex={textRowIndex}
      />
    );
  }
  return (
    <InputOptionRow
      index={index}
      option={row.option}
      highlightedIndex={highlightedIndex}
      onToggleRow={onToggleRow}
    />
  );
}

function TextInputRow({
  highlightedIndex,
  textRowIndex,
}: {
  highlightedIndex: number;
  textRowIndex: number;
}) {
  const {
    request: { allowMultiple },
    textInput,
    setTextInput,
    textInputOffset,
    setTextInputOffset,
    activeIndices,
    setActiveIndices,
  } = useInputRequest();
  const focused = highlightedIndex === textRowIndex;
  const selected = activeIndices.get(textRowIndex) ?? false;

  // Typing keeps the text row marked as selected, so a multi-select submission
  // pairs the typed text with the toggled option rows.
  const handleChange = useCallback(
    (value: string, offset: number) => {
      setTextInput(value);
      setTextInputOffset(offset);
      setActiveIndices(prev =>
        prev.get(textRowIndex) ? prev : new Map(prev).set(textRowIndex, true)
      );
    },
    [setTextInput, setTextInputOffset, setActiveIndices, textRowIndex]
  );

  if (!focused) {
    const label = isNonEmptyString(textInput)
      ? `${LIST_ITEM_SELECTED_SYMBOL} ${textInput}`
      : `${LIST_ITEM_SELECTED_SYMBOL} Type your own input…`;

    return <OptionLine selected={selected} highlighted={false} label={label} />;
  }

  const prompt = allowMultiple
    ? `${selected ? LIST_ITEM_CHECKED_SYMBOL : LIST_ITEM_UNCHECKED_SYMBOL} ${LIST_ITEM_SELECTED_SYMBOL} `
    : `${LIST_ITEM_SELECTED_SYMBOL} `;

  return (
    <InputField
      value={textInput}
      offset={textInputOffset}
      onChange={handleChange}
      prompt={prompt}
      placeholder="Type your own input…"
      color={Color.PRIMARY_FG}
    />
  );
}

function InputOptionRow({
  option,
  highlightedIndex,
  index,
  onToggleRow,
}: {
  option: InputOption;
  highlightedIndex: number;
  index: number;
  onToggleRow: (index: number) => void;
}) {
  const { activeIndices } = useInputRequest();
  const { ref, hovering } = useButtonState();
  const selected = activeIndices.get(index) ?? false;

  return (
    <Button
      ref={ref}
      backgroundColor={hovering ? Color.HOVER_BG : Color.BG}
      onMousePress={() => onToggleRow(index)}
    >
      <OptionLine
        selected={selected}
        highlighted={highlightedIndex === index}
        label={option.label}
        disabledReason={option.disabledReason}
      />
    </Button>
  );
}

function ActionBar({
  onCancel,
  onSelectRow,
  onSubmit,
}: {
  onCancel: Fn;
  onSelectRow: Fn;
  onSubmit: Fn;
}) {
  const {
    request: { allowMultiple, cancellable },
  } = useInputRequest();
  return (
    <Box gap={1} paddingTop={1} paddingX={1}>
      {cancellable && (
        <>
          <TextButton label="Cancel" onPress={onCancel} />
          <DotSeparator />
        </>
      )}
      {allowMultiple && (
        <>
          <TextButton label="Select" onPress={onSelectRow} />
          <DotSeparator />
        </>
      )}
      <TextButton
        label={`${allowMultiple ? 'Submit selection' : 'Select'} ↵`}
        onPress={onSubmit}
      />
    </Box>
  );
}

interface OptionLineProps {
  highlighted: boolean;
  selected: boolean;
  label: string;
  disabledReason?: string;
}

function OptionLine({
  highlighted,
  selected,
  label,
  disabledReason,
}: OptionLineProps) {
  const {
    request: { allowMultiple },
  } = useInputRequest();
  const disabled = isNonEmptyString(disabledReason);

  const prefixSymbol = allowMultiple
    ? selected
      ? LIST_ITEM_CHECKED_SYMBOL
      : LIST_ITEM_UNCHECKED_SYMBOL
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

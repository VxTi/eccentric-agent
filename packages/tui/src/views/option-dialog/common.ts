import {
  isNonEmptyArray,
  isNonEmptyString,
  isNotNil,
  type NonEmptyArray,
} from '@vxti/typed';
import {
  FREE_TEXT_INPUT_ID,
  type InputOption,
  type SelectedInputOptionResult,
} from '../../../lib/events/events';
import { type Optional, wrapOptional } from '../../../lib/optional';

const MIN_OPTION_ROWS = 6;
const MAX_OPTION_ROWS = 14;
const FIXED_DIALOG_ROWS = 12;

/**
 * Visible option rows for a given viewport: whatever the terminal has left
 * after the dialog's fixed chrome and its heading, clamped between the minimum
 * (always shown, even on cramped terminals) and the maximum.
 */
export function getVisibleOptionRowCount(
  viewportRows: number,
  headingRows: number,
  reservedRows = 0
): number {
  const availableRows =
    viewportRows - FIXED_DIALOG_ROWS - headingRows - reservedRows;

  // Reserved rows shrink the window itself, so the search row never pushes the
  // dialog past its normal maximum height.
  return Math.min(
    MAX_OPTION_ROWS - reservedRows,
    Math.max(MIN_OPTION_ROWS, availableRows)
  );
}

export function getFirstSelectableIndex(options: InputOption[]): number {
  return Math.max(
    0,
    options.findIndex(option => option.disabled !== true)
  );
}

export function getDialogRowCount(
  optionCount: number,
  withTextInputRow: boolean
): number {
  return optionCount + (withTextInputRow ? 1 : 0);
}

interface ResolveDialogSelectionProps {
  options: InputOption[];
  allowTextInput: boolean | undefined;
  activeIndices: Map<number, boolean>;
  highlightedIndex: number;
  textInput: string;
}

/**
 * Turns the dialog's interaction state into the options list to submit, or an
 * empty `Optional` when there is nothing valid to submit. Toggled entries win
 * over the highlighted row; the free-text row (index `options.length`) resolves
 * to a `FREE_TEXT_INPUT_ID` option only when the user actually typed something.
 */
export function resolveDialogSelection({
  options,
  allowTextInput,
  activeIndices,
  highlightedIndex,
  textInput,
}: ResolveDialogSelectionProps): Optional<
  NonEmptyArray<SelectedInputOptionResult>
> {
  return wrapOptional(() => {
    const toggled = [...activeIndices.entries()]
      .filter(([, active]) => active)
      .map(([index]) => index);
    const targets = isNonEmptyArray(toggled) ? toggled : [highlightedIndex];
    const selectable = targets.filter(index => !isDisabledRow(index, options));

    if (!isNonEmptyArray(selectable)) return undefined;

    const textRowIndex = allowTextInput ? options.length : -1;
    const optionResults = selectable
      .filter(index => index !== textRowIndex)
      .map(index => options[index])
      .filter((option): option is InputOption => isNotNil(option));

    if (isNonEmptyArray(optionResults)) return optionResults;

    return isNonEmptyString(textInput)
      ? [{ value: FREE_TEXT_INPUT_ID, label: textInput }]
      : undefined;
  });
}

export function isDisabledRow(index: number, options: InputOption[]): boolean {
  return index < options.length && options[index]?.disabled === true;
}

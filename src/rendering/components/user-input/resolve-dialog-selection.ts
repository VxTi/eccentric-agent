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

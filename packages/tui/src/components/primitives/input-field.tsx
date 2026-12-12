import { isEmptyString, isNonEmptyString } from '@vxti/typed';
import { Box, Text, usePaste, type Key } from 'ink';
import { type ReactNode, useCallback } from 'react';
import { LIST_ITEM_SELECTED_SYMBOL } from '../../../lib/constants';
import type { KeyPressEvent } from '../../../lib/events/types';
import {
  applyChunk,
  handleInput,
  insertAtCursor,
  isChunkEvent,
} from '../../../lib/input/handle-input';
import { type Optional, wrapOptional } from '../../../lib/optional';
import { Color } from '../../../lib/ui/colors';
import { useKeyPress } from '../../hooks';

const DEFAULT_PROMPT = `${LIST_ITEM_SELECTED_SYMBOL} `;

interface TextInputProps {
  value: string;
  offset: number;
  onChange: (value: string, offset: number) => void;
  placeholder?: string;
  prompt?: string;
  color?: string;
}

export function InputField({
  value,
  offset,
  onChange,
  placeholder,
  prompt = DEFAULT_PROMPT,
  color,
}: TextInputProps): ReactNode {
  const handleKeyPress = useCallback(
    (event: KeyPressEvent) => {
      const edit = handleTextInputKey(value, offset, event.char, event.key);
      if (!edit.hasValue()) return;
      event.stopPropagating();
      onChange(edit.value().value ?? value, edit.value().offset);
    },
    [value, offset, onChange]
  );

  useKeyPress(handleKeyPress);

  usePaste(text => {
    const inserted = insertAtCursor(value, offset, text);
    onChange(inserted.value, inserted.offset);
  });

  const column = Math.min(offset, value.length);

  if (isEmptyString(value)) {
    return (
      <Box>
        <Text color={color}>{prompt}</Text>
        <Text inverse> </Text>
        {isNonEmptyString(placeholder) && (
          <Text color={Color.PLACEHOLDER_FG} italic>
            {placeholder}
          </Text>
        )}
      </Box>
    );
  }

  return (
    <Box>
      <Text color={color}>{prompt}</Text>
      <Box flexWrap="wrap" flexShrink={1}>
        {value.split('').map((char, index) => (
          <Text key={index} color={color} inverse={index === column}>
            {char}
          </Text>
        ))}
        {column >= value.length && <Text inverse> </Text>}
      </Box>
    </Box>
  );
}

/**
 * Decides what a key press does to a single-line text buffer. Returns an
 * optional edit; an empty optional means the key is not ours and the hosting
 * view keeps handling it.
 */
export function handleTextInputKey(
  value: string,
  offset: number,
  char: string,
  key: Key
): Optional<{ value?: string; offset: number }> {
  return wrapOptional(() => {
    if (isHostOwnedKey(key)) return undefined;
    if (key.home) return { offset: 0 };
    if (key.end) return { offset: value.length };
    if (key.delete && !(key.ctrl || key.meta || key.super)) {
      if (offset >= value.length) return undefined;
      return {
        value: value.slice(0, offset) + value.slice(offset + 1),
        offset,
      };
    }
    // `handleInput` already yields an Optional edit; unwrap it so this
    // function returns a single Optional layer.
    if (isChunkEvent(char, key)) {
      const edit = applyChunkToLine(char, value, offset);
      return edit.hasValue() ? edit.value() : undefined;
    }
    const edit = handleInput(char, value, offset, key);
    return edit.hasValue() ? edit.value() : undefined;
  });
}

// Folds a coalesced keystroke chunk into a single-line edit. Insert actions
// carry the absolute value and offset, so the state to keep is simply the
// last insert seen.
function applyChunkToLine(
  chunk: string,
  value: string,
  offset: number
): Optional<{ value?: string; offset: number }> {
  return wrapOptional(() => {
    let edit: { value?: string; offset: number } | undefined;
    const chunks = applyChunk(chunk, value, offset);

    for (const action of chunks) {
      if (action.type === 'submit') {
        // A single-line field never submits; an embedded Enter only ends the
        // line, so the text typed before it is kept and the rest is dropped.
        return edit;
      }
      edit = { value: action.value, offset: action.offset };
    }
    return edit;
  });
}

// Keys the hosting view owns (submit, cancel, list navigation); a single-line
// input neither edits on them nor claims them.
function isHostOwnedKey(key: Key): boolean {
  return (
    key.return ||
    key.tab ||
    key.escape ||
    key.upArrow ||
    key.downArrow ||
    key.pageUp ||
    key.pageDown
  );
}

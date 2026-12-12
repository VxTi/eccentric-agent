import { isEmptyString, isNonEmptyArray, isNotNil } from '@vxti/typed';
import { type JSX, type ReactNode, memo, useEffect, useState } from 'react';
import { Box, Text } from 'ink';
import {
  CURSOR_BLINK_INTERVAL_MS,
  LIST_ITEM_SELECTED_SYMBOL,
} from '../../../lib/constants';
import { Color } from '../../../lib/ui/colors';
import { useInputArea } from '../../context/user-input-context';
import { UserInputRequestProvider } from '../../context/user-input-request-context';
import { InputRequestDialog } from '../../views/option-dialog/option-dialog';
import { InputSuggestions } from './input-suggestions';

const INPUT_PLACEHOLDER = 'Reference files with @, and type commands using / ↵';

export function PromptInputField(): JSX.Element {
  const { inputRequest } = useInputArea();

  if (isNonEmptyArray(inputRequest?.request.options)) {
    return (
      <UserInputRequestProvider
        request={inputRequest.request}
        requestId={inputRequest.id}
      >
        <InputRequestDialog key={inputRequest.id} />
      </UserInputRequestProvider>
    );
  }

  return (
    <Box
      width="100%"
      alignSelf="center"
      flexDirection="column"
      flexShrink={0}
      overflow="hidden"
    >
      <Box
        borderColor={Color.BORDER_FG}
        borderStyle="round"
        flexDirection="column"
        borderBackgroundColor={Color.BG}
      >
        <InputText />
      </Box>
      <InputSuggestions />
    </Box>
  );
}

function InputText(): ReactNode {
  const {
    input: { value, cursor },
  } = useInputArea();

  const [blinkState, setBlinkState] = useState<boolean>(false);

  useEffect(() => {
    const id = setInterval(
      () => setBlinkState(prev => !prev),
      CURSOR_BLINK_INTERVAL_MS
    );
    return () => clearInterval(id);
  }, []);

  if (isEmptyString(value)) {
    return (
      <Box flexDirection="row">
        <CursorPrefix />
        <Text inverse={blinkState}> </Text>
        <Text color={Color.PLACEHOLDER_FG} italic wrap="wrap">
          {INPUT_PLACEHOLDER}
        </Text>
      </Box>
    );
  }

  return (
    <Box flexDirection="column" flexShrink={1}>
      {value.split('\n').map((line, lineIndex) => (
        <InputLine
          key={lineIndex}
          content={line}
          isContinuation={lineIndex > 0}
          showCursor={blinkState && lineIndex === cursor.line}
          cursorColumn={lineIndex === cursor.line ? cursor.column : undefined}
        />
      ))}
    </Box>
  );
}

interface InputLineProps {
  content: string;
  cursorColumn: number | undefined;
  isContinuation: boolean;
  showCursor: boolean;
}

// Memoized so a keystroke re-renders only the edited line and a cursor blink
// only the line holding the cursor; per-character children are what makes
// flexWrap break long lines at the right columns.
const InputLine = memo(function InputLine({
  content,
  cursorColumn,
  isContinuation,
  showCursor,
}: InputLineProps) {
  const isCursorAtLineEnd =
    isNotNil(cursorColumn) && cursorColumn >= content.length;

  return (
    <Box flexDirection="row" flexWrap="wrap" flexShrink={1}>
      {isContinuation ? <Text>{'  '}</Text> : <CursorPrefix />}
      {content.split('').map((char, index) => (
        <Text key={index} inverse={showCursor && index === cursorColumn}>
          {char}
        </Text>
      ))}
      {isCursorAtLineEnd && <Text inverse={showCursor}> </Text>}
    </Box>
  );
});

function CursorPrefix() {
  return <Text>{LIST_ITEM_SELECTED_SYMBOL} </Text>;
}

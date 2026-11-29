import { isEmptyString, isNonEmptyArray, isNotNil } from '@vxti/typed';
import { type JSX, type ReactNode, memo, useEffect, useState } from 'react';
import { Box, Text } from 'ink';
import {
  BACKGROUND_COLOR,
  CURSOR_BLINK_INTERVAL_MS,
} from '../../../lib/constants';
import {
  useInputArea,
  UserInputProvider,
} from '../../context/user-input-context';
import { InputSuggestions } from './input-suggestions';
import { UserInputRequestDialog } from './user-input-request-dialog';

const INPUT_PLACEHOLDER = 'Reference files with @, and type commands using / ↵';

export function InputFieldContainer() {
  return (
    <UserInputProvider>
      <InputField />
    </UserInputProvider>
  );
}

export function InputField(): JSX.Element {
  const { inputRequest } = useInputArea();

  if (isNonEmptyArray(inputRequest?.request.options)) {
    return (
      <UserInputRequestDialog
        key={inputRequest.id}
        request={inputRequest.request}
      />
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
        borderColor="gray"
        borderStyle="round"
        flexDirection="column"
        borderBackgroundColor={BACKGROUND_COLOR}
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
        <Text color="gray" italic wrap="wrap">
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
  return <Text>❯ </Text>;
}

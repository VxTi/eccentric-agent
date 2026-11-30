import { Box, type DOMElement, useWindowSize } from 'ink';
import { type ReactNode, useRef } from 'react';
import { BACKGROUND_COLOR } from '../../lib/constants';
import { UserInputProvider } from '../context/user-input-context';
import { TopInfoBar } from './top-info-bar';
import { BottomInfoBar } from './bottom-info-bar';
import { ScrollList } from './primitives/scroll-list';
import { InputField } from './user-input/input-field';

export function App(): ReactNode {
  const scrollAreaRef = useRef<DOMElement>(null);
  const { rows, columns } = useWindowSize();
  return (
    <Box
      flexDirection="column"
      height={rows}
      width={columns}
      alignItems="center"
      backgroundColor={BACKGROUND_COLOR}
    >
      <Box
        flexGrow={1}
        flexDirection="column"
        width="100%"
        ref={scrollAreaRef}
        overflow="hidden"
      >
        <ScrollList containerRef={scrollAreaRef} />
      </Box>
      <Box
        flexDirection="column"
        width="100%"
        alignItems="center"
        flexShrink={0}
      >
        <UserInputProvider>
          <TopInfoBar />
          <InputField />
          <BottomInfoBar />
        </UserInputProvider>
      </Box>
    </Box>
  );
}

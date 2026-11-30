import { Box, type DOMElement, useWindowSize } from 'ink';
import { type ReactNode, type RefObject, useRef } from 'react';
import { BACKGROUND_COLOR } from '../../lib/constants';
import { UiKind } from '../../lib/ui/ui-kind';
import { useUi } from '../context/ui-context';
import { UserInputProvider } from '../context/user-input-context';
import { TopInfoBar } from './top-info-bar';
import { BottomInfoBar } from './bottom-info-bar';
import { McpScreen } from './mcp/mcp-screen';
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
      <UserInputProvider>
        <AppScreen scrollAreaRef={scrollAreaRef} />
      </UserInputProvider>
    </Box>
  );
}

function AppScreen({
  scrollAreaRef,
}: {
  scrollAreaRef: RefObject<DOMElement | null>;
}): ReactNode {
  const { ui } = useUi();

  if (ui === UiKind.Mcp) return <McpScreen />;
  return <ChatScreen scrollAreaRef={scrollAreaRef} />;
}

function ChatScreen({
  scrollAreaRef,
}: {
  scrollAreaRef: RefObject<DOMElement | null>;
}): ReactNode {
  return (
    <>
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
        <TopInfoBar />
        <InputField />
        <BottomInfoBar />
      </Box>
    </>
  );
}

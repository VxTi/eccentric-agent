import { Box, type DOMElement, useWindowSize } from 'ink';
import { type ReactNode, type RefObject, useRef } from 'react';
import { Color } from '../../lib/ui/colors';
import { AppView } from '../../lib/types/ui';
import { useAppView } from '../context/app-view-context';
import { UserInputProvider } from '../context/user-input-context';
import { TopInfoBar } from './top-info-bar';
import { BottomInfoBar } from './bottom-info-bar';
import { DiffScreen } from '../views/diff/diff-screen';
import { McpScreen } from '../views/mcp/mcp-screen';
import { LspScreen } from '../views/lsp/lsp-screen';
import { ScrollableMessageList } from '../views/message-list/message-list';
import { PromptInputField } from './prompt-input-field/prompt-input-field';

export function App(): ReactNode {
  const scrollAreaRef = useRef<DOMElement>(null);
  const { rows, columns } = useWindowSize();

  return (
    <Box
      flexDirection="column"
      height={rows}
      width={columns}
      alignItems="center"
      backgroundColor={Color.BG}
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
  const { view } = useAppView();

  if (view === AppView.MCP_OVERVIEW) return <McpScreen />;
  if (view === AppView.LSP_OVERVIEW) return <LspScreen />;
  if (view === AppView.DIFF) return <DiffScreen />;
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
        <ScrollableMessageList containerRef={scrollAreaRef} />
      </Box>
      <Box
        flexDirection="column"
        width="100%"
        alignItems="center"
        flexShrink={0}
      >
        <TopInfoBar />
        <PromptInputField />
        <BottomInfoBar />
      </Box>
    </>
  );
}

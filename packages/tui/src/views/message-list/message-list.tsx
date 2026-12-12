import { Box, type DOMElement } from 'ink';
import { type ReactNode, type RefObject } from 'react';
import { ScrollList } from '../../components/primitives/scroll-list';
import { WelcomingText } from '../../components/welcome-text';
import { useAgent } from '../../hooks/use-agent';
import { MemoizedChatMessage } from './memoized-chat-message';

export function ScrollableMessageList({
  containerRef,
}: {
  containerRef: RefObject<DOMElement | null>;
}): ReactNode {
  return (
    <ScrollList containerRef={containerRef} followContent>
      <WelcomingText />
      <MessageList />
    </ScrollList>
  );
}

export function MessageList(): ReactNode {
  const { messages } = useAgent();

  return (
    <Box
      width="100%"
      flexDirection="column"
      alignItems="center"
      flexGrow={1}
      paddingX={1}
      flexShrink={0}
      overflow="hidden"
    >
      {messages.map(message => (
        <MemoizedChatMessage key={message.id} message={message} />
      ))}
    </Box>
  );
}

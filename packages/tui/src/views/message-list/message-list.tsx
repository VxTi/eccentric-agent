import { Box, type DOMElement } from 'ink';
import { type ReactNode, type RefObject } from 'react';
import {
  ScrollList,
  type ScrollOverlayState,
} from '../../components/primitives/scroll-list';
import { TextButton } from '../../components/primitives/text-button';
import { WelcomingText } from '../../components/welcome-text';
import { useAgent } from '../../hooks/use-agent';
import { MemoizedChatMessage } from './memoized-chat-message';

const SCROLLABLE_AREA_THRESHOLD = 1.5;
const SCROLL_OFFSET_FROM_BOTTOM_THRESHOLD = 0.2;

export function isScrollToBottomButtonVisible({
  scrollTop,
  maxScroll,
  contentHeight,
  viewportHeight,
}: Pick<
  ScrollOverlayState,
  'scrollTop' | 'maxScroll' | 'contentHeight' | 'viewportHeight'
>): boolean {
  // The zero guards keep an unmeasured layout (metrics not yet reported) from
  // flashing the button.
  return (
    viewportHeight > 0 &&
    maxScroll > 0 &&
    contentHeight > SCROLLABLE_AREA_THRESHOLD * viewportHeight &&
    maxScroll - scrollTop >= SCROLL_OFFSET_FROM_BOTTOM_THRESHOLD * maxScroll
  );
}

export function ScrollableMessageList({
  containerRef,
}: {
  containerRef: RefObject<DOMElement | null>;
}): ReactNode {
  return (
    <ScrollList.Root containerRef={containerRef} followContent>
      <ScrollList.Content>
        <WelcomingText />
        <MessageList />
      </ScrollList.Content>
      <ScrollList.Overlay>
        {state =>
          isScrollToBottomButtonVisible(state) ? (
            <TextButton
              label="scroll to bottom"
              onPress={state.scrollToBottom}
            />
          ) : null
        }
      </ScrollList.Overlay>
    </ScrollList.Root>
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

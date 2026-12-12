import { type AssistantMessage, Color } from '@eccentric-agent/common';
import type { BaseProps } from './common';
import { Box, Text } from 'ink';
import { ChatMessageContent } from './chat-message-content';

export function AssistantChatMessage({ message }: BaseProps<AssistantMessage>) {
  return (
    <Box flexDirection="row" flexShrink={0} gap={1}>
      <Text color={Color.PRIMARY_FG}>◆</Text>
      <ChatMessageContent content={message.content} uid={message.id} />
    </Box>
  );
}

import { type ToolCallMessage } from '../../../lib/types/messages';
import type { BaseProps } from './common';
import { Box } from 'ink';
import { ChatMessageContent } from './chat-message-content';
import { MessagePrefix } from './generic-chat-message';

export function ToolCallChatMessage({ message }: BaseProps<ToolCallMessage>) {
  return (
    <Box flexShrink={0} flexDirection="column">
      <Box flexShrink={0} flexDirection="row" gap={1}>
        <MessagePrefix message={message} />
        <ChatMessageContent
          content={message.content}
          parts={message.parts}
          uid={message.id}
        />
      </Box>
    </Box>
  );
}

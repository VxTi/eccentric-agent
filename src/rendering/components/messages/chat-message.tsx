import type { BaseProps } from './common';
import { Box } from 'ink';
import { type Message, MessageType } from '../../../lib/types/messages';
import { AssistantChatMessage } from './assistant-chat-message';
import { GenericChatMessage } from './generic-chat-message';
import { UserChatMessage } from './user-chat-message';

export function ChatMessage({ message }: BaseProps<Message>) {
  return (
    <Box
      alignSelf="flex-start"
      width="100%"
      justifyContent="flex-start"
      flexShrink={0}
      paddingBottom={1}
    >
      <ModelMessageText message={message} />
    </Box>
  );
}

function ModelMessageText({ message }: BaseProps<Message>) {
  switch (message.type) {
    case MessageType.USER:
      return <UserChatMessage message={message} />;
    case MessageType.ASSISTANT:
      return <AssistantChatMessage message={message} />;
    case MessageType.GENERIC:
      return <GenericChatMessage message={message} />;
  }
}

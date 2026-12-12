import {
  type GenericMessage,
  type ToolCallMessage,
} from '../../../lib/types/messages';
import { Color } from '../../../lib/ui/colors';
import type { BaseProps } from './common';
import { Box, Text } from 'ink';
import { Spinner } from '../../components/primitives/spinner';
import { ChatMessageContent } from './chat-message-content';

export function GenericChatMessage({ message }: BaseProps<GenericMessage>) {
  return (
    <Box flexShrink={0} flexDirection="row" gap={1}>
      <MessagePrefix message={message} />
      <ChatMessageContent content={message.content} uid={message.id} />
    </Box>
  );
}

export function MessagePrefix({
  message,
}: BaseProps<GenericMessage | ToolCallMessage>) {
  if (message.failure) {
    return (
      <Text color={Color.ERROR_FG} bold>
        ✖
      </Text>
    );
  }
  if (message.loading) {
    return <Spinner />;
  }
  return;
}

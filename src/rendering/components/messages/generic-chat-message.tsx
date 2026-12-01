import { Color } from '../../../lib/constants';
import type { GenericMessage } from '../../../lib/types/messages';
import type { BaseProps } from './common';
import { Box, Text } from 'ink';
import { Spinner } from '../primitives/spinner';
import { ChatMessageContent } from './chat-message-content';

export function GenericChatMessage({ message }: BaseProps<GenericMessage>) {
  return (
    <Box flexShrink={0} flexDirection="row" gap={1}>
      <MessagePrefix message={message} />
      <ChatMessageContent
        content={message.content}
        parts={message.parts}
        uid={message.id}
      />
    </Box>
  );
}

function MessagePrefix({ message }: BaseProps<GenericMessage>) {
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

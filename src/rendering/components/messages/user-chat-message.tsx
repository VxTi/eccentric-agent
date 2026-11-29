import { Box, Text } from 'ink';
import { isNotNil } from '@vxti/typed';
import type { UserMessage } from '../../../lib/types/messages';
import { attachedFilesNote } from '../../../lib/utils/message-utils';
import { ChatMessageContent } from './chat-message-content';
import { type BaseProps } from './common';

export function UserChatMessage({ message }: BaseProps<UserMessage>) {
  const note = attachedFilesNote(message.attachedFiles);

  return (
    <Box
      flexDirection="row"
      flexShrink={0}
      marginBottom={1}
      paddingLeft={1}
      paddingRight={1}
      backgroundColor="#222222"
      borderLeft
      borderTop={false}
      borderBottom={false}
      borderRight={false}
      borderLeftColor="red"
      borderStyle="single"
      width="100%"
      gap={1}
    >
      <Text>Me</Text>
      <Text color="#777777">▶</Text>
      <Box flexDirection="column">
        <ChatMessageContent content={message.content} uid={message.id} />
        {isNotNil(note) && <Text>{note}</Text>}
      </Box>
    </Box>
  );
}

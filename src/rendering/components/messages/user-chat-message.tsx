import { Box, Text } from 'ink';
import { isNotNil } from '@vxti/typed';
import type { UserMessage } from '../../../lib/types/messages';
import { Color } from '../../../lib/ui/colors';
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
      backgroundColor={Color.HOVER_BG}
      borderLeftColor={Color.PRIMARY_FG}
      borderLeft
      borderTop={false}
      borderBottom={false}
      borderRight={false}
      borderStyle="single"
      width="100%"
      gap={1}
    >
      <Text>Me</Text>
      <Text color={Color.DISABLED_FG}>▶</Text>
      <Box flexDirection="column">
        <ChatMessageContent content={message.content} uid={message.id} />
        {isNotNil(note) && <Text>{note}</Text>}
      </Box>
    </Box>
  );
}

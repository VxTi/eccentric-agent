import type { Message } from '@eccentric-agent/utils';
import type { BaseProps } from './common';
import { memo } from 'react';
import { ChatMessage } from './chat-message';

export const MemoizedChatMessage = memo<BaseProps<Message>>(ChatMessage);

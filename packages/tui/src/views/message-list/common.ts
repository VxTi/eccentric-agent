import type { Message } from '@eccentric-agent/common';

export interface BaseProps<T extends Message> {
  message: T;
}

import type { Message } from '@eccentric-agent/utils';

export interface BaseProps<T extends Message> {
  message: T;
}

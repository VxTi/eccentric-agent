import type { Message } from '../../../lib/types/messages';

export interface BaseProps<T extends Message> {
  message: T;
}

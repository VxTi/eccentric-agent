import { describe, it, expect, vi } from 'vitest';
import { MessageType } from '../types/messages';
import { UiKind } from '../ui/ui-kind';
import {
  type AgentMessageEvent,
  emitEvent,
  EventName,
  eventOn,
  type RequestUiEvent,
  subscribeEvent,
} from './events';

describe('Events', () => {
  it('should handle event subscription correctly', () => {
    const handler = vi.fn();

    subscribeEvent(EventName.AGENT_MESSAGE, handler);
    emitEvent(EventName.AGENT_MESSAGE, {
      type: MessageType.GENERIC,
      content: 'Hello world!',
      id: '123',
    });

    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith(
      expect.objectContaining<Pick<AgentMessageEvent, 'detail'>>({
        detail: {
          type: MessageType.GENERIC,
          content: 'Hello world!',
          id: '123',
        },
      })
    );
  });

  it('should deliver the requested UI kind as the event detail', () => {
    const handler = vi.fn();
    const cleanup = eventOn(EventName.REQUEST_UI, handler);

    emitEvent(EventName.REQUEST_UI, UiKind.Mcp);
    cleanup();

    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith(
      expect.objectContaining<Pick<RequestUiEvent, 'detail'>>({
        detail: UiKind.Mcp,
      })
    );
  });

  it('should stop delivering UI requests once unsubscribed', () => {
    const handler = vi.fn();

    eventOn(EventName.REQUEST_UI, handler)();
    emitEvent(EventName.REQUEST_UI, UiKind.Chat);

    expect(handler).not.toHaveBeenCalled();
  });
});

import { describe, it, expect, vi } from 'vitest';
import { MessageType } from '@eccentric-agent/utils';
import { createSessionId } from '../session';
import { AppView } from '../types/ui';
import {
  type AgentMessageEvent,
  emitEvent,
  EventName,
  eventOn,
  type RequestAppViewEvent,
  subscribeEvent,
} from './events';

describe('Events', () => {
  it('should handle event subscription correctly', () => {
    const handler = vi.fn();
    const sessionId = createSessionId();

    subscribeEvent(EventName.AGENT_MESSAGE, handler);
    emitEvent(EventName.AGENT_MESSAGE, sessionId, {
      type: MessageType.GENERIC,
      content: 'Hello world!',
      id: '123',
    });

    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith(
      expect.objectContaining<Pick<AgentMessageEvent, 'detail'>>({
        detail: {
          sessionId,
          message: {
            type: MessageType.GENERIC,
            content: 'Hello world!',
            id: '123',
          },
        },
      })
    );
  });

  it('should deliver the requested UI kind as the event detail', () => {
    const handler = vi.fn();
    const cleanup = eventOn(EventName.REQUEST_VIEW, handler);

    emitEvent(EventName.REQUEST_VIEW, AppView.MCP_OVERVIEW);
    cleanup();

    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith(
      expect.objectContaining<Pick<RequestAppViewEvent, 'detail'>>({
        detail: AppView.MCP_OVERVIEW,
      })
    );
  });

  it('should stop delivering UI requests once unsubscribed', () => {
    const handler = vi.fn();

    eventOn(EventName.REQUEST_VIEW, handler)();
    emitEvent(EventName.REQUEST_VIEW, AppView.CHAT);

    expect(handler).not.toHaveBeenCalled();
  });

  it('should never subscribe the handler when the signal was already aborted', () => {
    const handler = vi.fn();

    eventOn(EventName.REQUEST_VIEW, handler, AbortSignal.abort())();

    emitEvent(EventName.REQUEST_VIEW, AppView.CHAT);

    expect(handler).not.toHaveBeenCalled();
  });

  it('should keep unsubscribing through the abort signal after it fires', () => {
    const handler = vi.fn();
    const controller = new AbortController();
    eventOn(EventName.REQUEST_VIEW, handler, controller.signal);

    controller.abort();
    emitEvent(EventName.REQUEST_VIEW, AppView.CHAT);

    expect(handler).not.toHaveBeenCalled();
  });

  it('should keep manual cleanup a harmless no-op once the abort signal has fired', () => {
    const handler = vi.fn();
    const controller = new AbortController();
    const cleanup = eventOn(EventName.REQUEST_VIEW, handler, controller.signal);

    controller.abort();
    expect(() => cleanup()).not.toThrow();
  });

  it('should remove the pending abort listener when manual cleanup runs before the abort', () => {
    const controller = new AbortController();
    const removeAbortListener = vi.spyOn(
      controller.signal,
      'removeEventListener'
    );

    const cleanup = eventOn(EventName.REQUEST_VIEW, vi.fn(), controller.signal);
    cleanup(); // should invoke `removeAbortListener`

    expect(removeAbortListener).toHaveBeenCalledWith(
      'abort',
      expect.any(Function)
    );
  });
});

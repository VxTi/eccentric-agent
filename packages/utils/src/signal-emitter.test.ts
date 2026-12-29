import { describe, it, expect, vi } from 'vitest';
import { SignalEmitter } from './signal-emitter';

interface TestEventMap {
  ping: [value: number];
}

describe('SignalEmitter', () => {
  it('invokes the listener and removes it through the returned cleanup when no signal is given', () => {
    const emitter = new SignalEmitter<TestEventMap>();
    const listener = vi.fn();
    const detach = emitter.listen('ping', listener);

    emitter.emit('ping', 1);
    expect(listener).toHaveBeenCalledOnce();
    expect(listener).toHaveBeenCalledWith(1);

    listener.mockReset();

    detach();
    emitter.emit('ping', 2);
    expect(listener).not.toHaveBeenCalled();
  });

  it('removes the listener when the signal aborts', () => {
    const emitter = new SignalEmitter<TestEventMap>();
    const listener = vi.fn();
    const controller = new AbortController();
    emitter.listen('ping', listener, controller.signal);

    emitter.emit('ping', 1);
    expect(listener).toHaveBeenCalledOnce();
    expect(listener).toHaveBeenCalledWith(1);

    listener.mockReset();

    controller.abort();
    emitter.emit('ping', 2);
    expect(listener).not.toHaveBeenCalled();
  });

  it('never subscribes the listener when the signal was already aborted before listen', () => {
    const emitter = new SignalEmitter<TestEventMap>();
    const listener = vi.fn();
    const controller = new AbortController();
    controller.abort();
    const detach = emitter.listen('ping', listener, controller.signal);

    // The abort event never fires on an already-aborted signal, so
    // subscribing would leak the listener with no cleanup path.
    emitter.emit('ping', 1);
    expect(listener).not.toHaveBeenCalled();

    detach();
    emitter.emit('ping', 2);
    expect(listener).not.toHaveBeenCalled();
  });

  it('removes the abort listener from the signal when the returned cleanup runs before any abort', () => {
    const emitter = new SignalEmitter<TestEventMap>();
    const controller = new AbortController();
    const removeAbortListener = vi.spyOn(
      controller.signal,
      'removeEventListener'
    );

    emitter.listen('ping', vi.fn(), controller.signal)();

    expect(removeAbortListener).toHaveBeenCalledWith(
      'abort',
      expect.any(Function)
    );
  });
});

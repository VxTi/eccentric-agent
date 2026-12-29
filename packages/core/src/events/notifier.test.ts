import { describe, it, vi, expect } from 'vitest';
import { ChannelRegistry } from './channel-registry';

describe('notifier', () => {
  it('invokes callback function when channel is notified', () => {
    const notifier = new ChannelRegistry();
    const callbackFn = vi.fn();
    const channel = notifier.subscribe('some channel', callbackFn);

    channel.notify('hey!');

    expect(callbackFn).toHaveBeenCalledTimes(1);
    expect(callbackFn).toHaveBeenCalledWith('hey!', channel);
  });

  it('throws an error when trying to subscribe to an already-subscribed channel', () => {
    const notifier = new ChannelRegistry();
    const callbackFn = vi.fn();
    // Should be fine
    notifier.subscribe('some channel', callbackFn);
    expect(() =>
      notifier.subscribe('some channel', callbackFn)
    ).toThrowErrorMatchingInlineSnapshot(
      `[Error: Channel 'some channel' is already subscribed to]`
    );
  });
});

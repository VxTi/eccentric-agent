export type ChannelNotifierFn<T> = (arg: T, channel: Channel<T>) => any;

export class Channel<T> {
  private readonly notifier: ChannelNotifierFn<T>;

  public readonly channelId: string;

  constructor(channelId: string, notifier: ChannelNotifierFn<T>) {
    this.notifier = notifier;
    this.channelId = channelId;
  }

  public notify(arg: T): void {
    this.notifier(arg, this);
  }
}

export class ChannelRegistry {
  private readonly channels: Map<string, Channel<any>> = new Map();

  public subscribe<T>(
    channelId: string,
    notifier: ChannelNotifierFn<T>
  ): Channel<T> {
    if (this.channels.has(channelId)) {
      throw new Error(`Channel '${channelId}' is already subscribed to`);
    }
    const channel = new Channel(channelId, notifier);
    this.channels.set(channelId, channel);
    return channel;
  }

  public unsubscribe(channelId: string): void {
    if (!this.channels.has(channelId)) {
      throw new Error(`Channel '${channelId}' does not exist`);
    }

    this.channels.delete(channelId);
  }
}

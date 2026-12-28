type NotifierFn<T> = (arg: T) => any;

export class NotifierChannel<T> {
  constructor(
    public readonly channelId: string,
    private readonly notifier: NotifierFn<T>
  ) {
    notifier.bind(this);
  }

  public notify(arg: T): void {
    this.notifier(arg);
  }
}

export class Notifier {
  private readonly channels: Map<string, NotifierChannel<any>> = new Map();

  public subscribe<T>(
    channelId: string,
    notifier: NotifierFn<T>
  ): NotifierChannel<T> {
    if (this.channels.has(channelId)) {
      throw new Error(`Channel '${channelId}' is already subscribed to`);
    }
    const channel = new NotifierChannel(channelId, notifier);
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

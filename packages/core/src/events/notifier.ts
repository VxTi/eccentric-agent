import type { SessionRef } from '../session';

type NotifierFn<T> = (arg: T) => any;
type InterceptorFn<T> = (args: T) => T;

export class NotifierChannel<T> {
  constructor(
    public readonly channelId: string,
    /** The session this channel belongs to; emissions through it carry it. */
    public readonly session: SessionRef,
    private readonly notifier: NotifierFn<T>,
    private readonly interceptors: InterceptorFn<T>[] = []
  ) {
    notifier.bind(this);
  }

  public addInterceptor(interceptor: InterceptorFn<T>): void {
    this.interceptors.push(interceptor);
  }

  public removeInterceptor(interceptor: InterceptorFn<T>): void {
    const index = this.interceptors.indexOf(interceptor);
    if (index !== -1) this.interceptors.splice(index, 1);
  }

  public notify(arg: T): void {
    const args: T = this.interceptors.reduce<T>(
      (preInterceptedArgs, interceptor) => interceptor(preInterceptedArgs),
      arg
    );
    this.notifier(args);
  }
}

export class Notifier {
  constructor(
    private readonly session: SessionRef,
    private readonly channels: Map<string, NotifierChannel<any>> = new Map()
  ) {}

  public subscribe<T>(
    channelId: string,
    notifier: NotifierFn<T>
  ): NotifierChannel<T> {
    if (this.channels.has(channelId)) {
      throw new Error(`Channel '${channelId}' is already subscribed to`);
    }
    const channel = new NotifierChannel(channelId, this.session, notifier);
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

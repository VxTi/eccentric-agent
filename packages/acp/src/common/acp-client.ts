export abstract class AcpClient {
  public abstract connect(stream: any, options?: any): any;

  public abstract close(): void;

  protected abstract prompt(ctx: any): Promise<any>;

  protected abstract registerHandlers(): void;

  protected abstract createSession(ctx: any): Promise<any>;

  protected abstract cancel(ctx: any): void;

  protected abstract initialize(ctx: any): any;
}

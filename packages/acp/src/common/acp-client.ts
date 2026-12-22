export abstract class AcpClient {
  public abstract connect(stream: any, options?: any): unknown;

  public abstract close(): void;

  protected abstract prompt(ctx: any): Promise<unknown>;

  protected abstract registerHandlers(): void;

  protected abstract createSession(ctx: any): Promise<unknown>;

  protected abstract cancel(ctx: any): void;

  protected abstract initialize(ctx: any): unknown;
}

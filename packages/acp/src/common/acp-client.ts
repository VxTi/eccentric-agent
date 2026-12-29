export interface IAcpClient {
  connect(stream: any, options?: any): unknown;

  close(): void;
}

export interface AcpClient {
  connect(stream: any, options?: any): unknown;

  close(): void;
}

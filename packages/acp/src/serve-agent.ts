import type { AgentConnection, Stream } from '@agentclientprotocol/sdk';
import { ACP } from './acp';
import { log } from './logger';

/** Runs an ACP agent over the given transport until the connection closes. */
export async function serve(stream: Stream): Promise<AgentConnection> {
  log('serving ACP over stdio');
  const connection = new ACP().connect(stream);
  const shutdown = (): void => connection.close();
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  try {
    await connection.closed;
  } finally {
    // Repeated serve() calls (tests) must not stack signal handlers.
    process.off('SIGINT', shutdown);
    process.off('SIGTERM', shutdown);
  }
  log('connection closed');
  return connection;
}

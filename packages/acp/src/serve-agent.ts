import {
  agentProtocolRouter,
  type Stream,
} from '@agentclientprotocol/sdk/experimental/v2';
import { Acp } from './v2/acp';
import { AcpV1 } from './v1/acp';
import { AgentEngine } from './common/agent-engine';
import { log } from './logger';

/** Serves both protocol versions over the given transport until the routed
 *  connection closes: the router waits for the client's `initialize` and
 *  hands the connection to the v1 or v2 app for the negotiated version. A
 *  repeated `initialize` that switches versions tears the old route's
 *  sessions down and keeps serving on the new one. */
export async function serve(stream: Stream): Promise<void> {
  log('serving ACP over stdio');
  // One engine behind both apps: the version adapters share the session
  // registry, prompt registries and connection state, so a connection serves
  // the same agent regardless of the negotiated version.
  const engine = new AgentEngine();
  const v1 = new AcpV1({ engine });
  const v2 = new Acp({ engine });
  const routed = agentProtocolRouter().withV1(v1).withV2(v2).connect(stream);
  // The routed connection has no `close()`; shutdown goes through the live
  // connection each adapter tracks on the shared engine.
  const shutdown = (): void => {
    v1.shutdown();
    v2.shutdown();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  try {
    await routed.closed;
  } finally {
    // Repeated serve() calls (tests) must not stack signal handlers.
    process.off('SIGINT', shutdown);
    process.off('SIGTERM', shutdown);
  }
  log('connection closed');
}

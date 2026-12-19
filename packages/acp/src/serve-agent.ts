import { v2 } from './acp';
import { AcpV2 } from './v2/acp';
import { AcpV1 } from './v1/acp';
import { AgentEngine } from './common/agent-engine';
import { log } from './logger';

/** Serves both protocol versions over the given transport until the routed
 *  connection closes: the router waits for the client's `initialize` and
 *  hands the connection to the v1 or v2 app for the negotiated version. A
 *  repeated `initialize` that switches versions tears the old route's
 *  sessions down and keeps serving on the new one. */
export async function serve(stream: v2.Stream): Promise<void> {
  log('serving ACP over stdio');
  // One engine behind both apps: the version adapters share the session
  // registry, prompt registries and connection state, so a connection serves
  // the same agent regardless of the negotiated version.
  const engine = new AgentEngine();
  const v1Instance = new AcpV1({ engine });
  const v2Instance = new AcpV2({ engine });
  const routed = v2
    .agentProtocolRouter()
    .withV1(v1Instance)
    .withV2(v2Instance)
    .connect(stream);
  // The routed connection has no `close()`; shutdown goes through the live
  // connection each adapter tracks on the shared engine.
  const shutdown = (): void => {
    v1Instance.shutdown();
    v2Instance.shutdown();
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

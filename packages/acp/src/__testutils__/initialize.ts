import type { SessionId } from '@eccentric-agent/core';
import type { v1, v2 } from '../acp';

/** Every capability a v1 client can advertise; the gating tests drop entries
 *  from it. */
export const ALL_CAPABILITIES: v1.ClientCapabilities = {
  session: { configOptions: { boolean: {} }, notices: {}, compaction: {} },
  plan: {},
  subagents: {},
  elicitation: { form: {} },
};

export const TEST_CWD = '/tmp/acp-test-cwd';

export async function initializeV2(
  agent: v2.ClientContext,
  capabilities?: v2.ClientCapabilities
): Promise<void> {
  await agent.request('initialize', {
    protocolVersion: 2,
    info: { name: 'test-client', version: '1.0.0' },
    ...(capabilities ? { capabilities } : {}),
  });
}

export async function initializeV1(
  agent: v1.ClientContext,
  capabilities: v1.ClientCapabilities = ALL_CAPABILITIES
): Promise<v1.InitializeResponse> {
  return agent.request('initialize', {
    protocolVersion: 1,
    clientInfo: { name: 'test-client', version: '1.0.0' },
    clientCapabilities: capabilities,
  });
}

// The two protocol versions' `ClientContext` are nominal classes (private
// members), so neither type accepts the other's instance; `newSession` is
// shared, hence this structural narrowing that both satisfy.
export interface SharedClientContext {
  request: (
    method: 'session/new',
    params: { cwd: string; mcpServers: never[] }
  ) => Promise<{ sessionId: string }>;
}

export async function newSession(
  agent: SharedClientContext,
  cwd: string = TEST_CWD
): Promise<SessionId> {
  const response = await agent.request('session/new', {
    cwd,
    mcpServers: [],
  });
  return response.sessionId as SessionId;
}

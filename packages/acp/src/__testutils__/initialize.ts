import {
  type ClientCapabilities,
  type ClientContext,
  type InitializeResponse,
} from '@agentclientprotocol/sdk';
import {
  type ClientCapabilities as V2ClientCapabilities,
  type ClientContext as V2ClientContext,
} from '@agentclientprotocol/sdk/experimental/v2';
import type { SessionId } from '@eccentric-agent/core';

/** Every capability a v1 client can advertise; the gating tests drop entries
 *  from it. */
export const ALL_CAPABILITIES: ClientCapabilities = {
  session: { configOptions: { boolean: {} }, notices: {}, compaction: {} },
  plan: {},
  subagents: {},
  elicitation: { form: {} },
};

export const TEST_CWD = '/tmp/acp-test-cwd';

export async function initializeV2(
  agent: V2ClientContext,
  capabilities?: V2ClientCapabilities
): Promise<void> {
  await agent.request('initialize', {
    protocolVersion: 2,
    info: { name: 'test-client', version: '1.0.0' },
    ...(capabilities ? { capabilities } : {}),
  });
}

export async function initializeV1(
  agent: ClientContext,
  capabilities: ClientCapabilities = ALL_CAPABILITIES
): Promise<InitializeResponse> {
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

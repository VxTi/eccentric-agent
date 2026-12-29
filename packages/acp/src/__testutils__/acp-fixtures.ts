import {
  type AgentInstance,
  type AgentInstanceFactory,
  type AgentInstanceFactoryProps,
  type AgentInstanceProps,
} from '@eccentric-agent/core';
import {
  mockAgent,
  mockAgentInstance,
} from '@eccentric-agent/core/__testutils__/agent-fixtures';
import {
  type MockAgent,
  type MockAgentProps,
} from '@eccentric-agent/core/__testutils__/mock-agent';
import { AcpV1 } from '../v1/acp';
import { AcpV2 } from '../v2/acp';
import { v1, v2 } from '../acp';
import { connectOverPipe } from './pipe';

export const CANCELLED_PERMISSION: v1.RequestPermissionResponse = {
  outcome: { outcome: 'cancelled' },
};

const CANCELLED_ELICITATION: v2.CreateElicitationResponse = {
  action: 'cancel',
};

/** Mock options shared by both protocol versions' harnesses. */
export interface AcpMockOptions {
  /** Merged over the factory props of every created mock agent. */
  mock?: MockAgentProps;
  /** Per-session mock config, consumed in session/new order; merged over
   *  `mock`. */
  sessionConfigs?: MockAgentProps[];
  /** Extra agent-instance config built from the factory props. */
  instanceUpdates?: (
    props: AgentInstanceFactoryProps
  ) => Partial<Pick<AgentInstanceProps, 'mcpServers'>>;
  /** Adjusts the instance before it is handed back; returns the instance to
   *  keep it. */
  configureInstance?: (
    instance: AgentInstance,
    props: AgentInstanceFactoryProps
  ) => AgentInstance;
}

export interface AcpV1HarnessOptions extends AcpMockOptions {
  /** Defaults to the cancelled outcome. */
  answerPermission?: (
    request: v1.RequestPermissionRequest
  ) => v1.RequestPermissionResponse | Promise<v1.RequestPermissionResponse>;
}

export interface AcpV2HarnessOptions extends AcpMockOptions {
  /** Defaults to the cancelled outcome. */
  answerPermission?: (
    request: v2.RequestPermissionRequest
  ) => v2.RequestPermissionResponse | Promise<v2.RequestPermissionResponse>;
  /** Defaults to a cancelled elicitation. */
  answerElicitation?: (
    request: v2.CreateElicitationRequest
  ) => v2.CreateElicitationResponse;
  /** The client holds pending requests open until the agent cancels them
   *  (`$/cancel_request`), then answers the cancelled outcome. */
  holdPendingRequests?: boolean;
}

export interface AcpV1Harness {
  acp: AcpV1;
  agent: v1.ClientContext;
  updates: v1.SessionNotification[];
  permissionRequests: v1.RequestPermissionRequest[];
  /** Every raw agent→client message, so tests can observe notifications the
   *  SDK client consumes internally (such as `$/cancel_request`). */
  wire: v1.AnyMessage[];
  mocks: MockAgent[];
  props: Array<{ cwd: string; signal: AbortSignal }>;
  close: () => void;
}

export interface AcpV2Harness {
  acp: AcpV2;
  agent: v2.ClientContext;
  updates: v2.UpdateSessionNotification[];
  permissionRequests: v2.RequestPermissionRequest[];
  elicitationRequests: v2.CreateElicitationRequest[];
  /** Every raw agent→client message, so tests can observe notifications the
   *  SDK client consumes internally (such as `$/cancel_request`). */
  wire: v2.AnyMessage[];
  mocks: MockAgent[];
  props: Array<{ cwd: string; signal: AbortSignal }>;
  /** How many held requests the client dismissed because their request
   *  signal aborted — the `$/cancel_request` side effect. */
  dismissals: { permissions: number; elicitations: number };
  close: () => void;
}

function mockAgentFactoryOf(
  options: AcpMockOptions,
  mocks: MockAgent[],
  props: Array<{ cwd: string; signal: AbortSignal }>
): AgentInstanceFactory {
  return factoryProps => {
    const mock = mockAgent({
      ...factoryProps,
      ...options.mock,
      ...options.sessionConfigs?.[mocks.length],
    });
    mocks.push(mock);
    props.push({
      cwd: factoryProps.cwd,
      signal: factoryProps.lifetimeController.signal,
    });
    const instance = mockAgentInstance(
      mock,
      options.instanceUpdates?.(factoryProps)
    );
    return options.configureInstance?.(instance, factoryProps) ?? instance;
  };
}

/** Resolves once the client-side request signal aborts — the SDK aborts it
 *  when the agent cancels the request with `$/cancel_request`. */
function holdUntilCancelled(signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    if (signal.aborted) {
      resolve();
      return;
    }
    signal.addEventListener('abort', () => resolve(), { once: true });
  });
}

/** An AcpV1 app wired to a test client over a pipe: every session gets a
 *  scripted MockAgent, the client records `session/update` notifications and
 *  permission requests, and `close` ends the pipe. */
export function makeAcpV1Harness(
  options: AcpV1HarnessOptions = {}
): AcpV1Harness {
  const mocks: MockAgent[] = [];
  const props: Array<{ cwd: string; signal: AbortSignal }> = [];
  const acp = new AcpV1({
    agentFactory: mockAgentFactoryOf(options, mocks, props),
  });

  const updates: v1.SessionNotification[] = [];
  const clientApp = v1.client({ name: 'test-client' });
  clientApp.onNotification('session/update', ctx => {
    updates.push(ctx.params);
  });
  const permissionRequests: v1.RequestPermissionRequest[] = [];
  clientApp.onRequest('session/request_permission', ctx => {
    permissionRequests.push(ctx.params);
    return (options.answerPermission ?? (() => CANCELLED_PERMISSION))(
      ctx.params
    );
  });

  const wire: v1.AnyMessage[] = [];
  const pipe = connectOverPipe(acp, clientApp, message => wire.push(message));

  return {
    acp,
    agent: pipe.connection.agent,
    updates,
    permissionRequests,
    wire,
    mocks,
    props,
    close: pipe.close,
  };
}

/** An AcpV2 app wired to a test client over a pipe: every session gets a
 *  scripted MockAgent, the client records `session/update` notifications,
 *  permission and elicitation requests, and `close` ends the pipe. */
export function makeAcpV2Harness(
  options: AcpV2HarnessOptions = {}
): AcpV2Harness {
  const mocks: MockAgent[] = [];
  const props: Array<{ cwd: string; signal: AbortSignal }> = [];
  const acp = new AcpV2({
    agentFactory: mockAgentFactoryOf(options, mocks, props),
  });

  const updates: v2.UpdateSessionNotification[] = [];
  const clientApp = v2.client({ name: 'test-client' });
  clientApp.onNotification('session/update', ctx => {
    updates.push(ctx.params);
  });
  const permissionRequests: v2.RequestPermissionRequest[] = [];
  const elicitationRequests: v2.CreateElicitationRequest[] = [];
  const dismissals = { permissions: 0, elicitations: 0 };
  clientApp.onRequest('session/request_permission', ctx => {
    permissionRequests.push(ctx.params);
    if (options.holdPendingRequests) {
      return holdUntilCancelled(ctx.signal).then(() => {
        dismissals.permissions++;
        return CANCELLED_PERMISSION;
      });
    }
    return (options.answerPermission ?? (() => CANCELLED_PERMISSION))(
      ctx.params
    );
  });
  clientApp.onRequest('elicitation/create', ctx => {
    elicitationRequests.push(ctx.params);
    if (options.holdPendingRequests) {
      return holdUntilCancelled(ctx.signal).then(() => {
        dismissals.elicitations++;
        return CANCELLED_ELICITATION;
      });
    }
    return (options.answerElicitation ?? (() => CANCELLED_ELICITATION))(
      ctx.params
    );
  });

  const wire: v2.AnyMessage[] = [];
  const pipe = connectOverPipe(acp, clientApp, message => wire.push(message));

  return {
    acp,
    agent: pipe.connection.agent,
    updates,
    permissionRequests,
    elicitationRequests,
    wire,
    mocks,
    props,
    dismissals,
    close: pipe.close,
  };
}

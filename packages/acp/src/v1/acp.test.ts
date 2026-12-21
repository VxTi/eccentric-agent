import {
  client,
  type ClientCapabilities,
  type ClientContext,
  type InitializeResponse,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionNotification,
} from '@agentclientprotocol/sdk';
import {
  AgentEvents,
  AgentMetadata,
  getApplicationLogFilePath,
  SkillInclusion,
  ToolSelectionOption,
} from '@eccentric-agent/core';
import {
  DeferredTaskStatus,
  makeDiffMessagePart,
  MessageType,
  type ToolCallMessage,
} from '@eccentric-agent/utils';
import { makeSkill } from '@eccentric-agent/core/__testutils__/agent-fixtures';
import {
  FakeAgent,
  type FakeAgentProps,
  type FakeSubagent,
} from '@eccentric-agent/core/__testutils__/fake-agent';
import { fakeFs } from '@eccentric-agent/utils/__testutils__/fake-fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import packageManifest from '../../package.json';
import { AcpV1 } from './acp';
import {
  connectOverPipe,
  teardownApplicationLogFixture,
  useApplicationLogFixture,
} from '../__testutils__';

vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const { fakeNodeFsModule } =
    await import('@eccentric-agent/utils/__testutils__/fake-fs');
  return fakeNodeFsModule(actual);
});

const TEST_CWD = '/tmp/acp-v1-test-cwd';

beforeEach(useApplicationLogFixture);
afterEach(teardownApplicationLogFixture);

/** Every capability a v1 client can advertise; the gating tests drop entries
 *  from it. */
const ALL_CAPABILITIES: ClientCapabilities = {
  session: { configOptions: { boolean: {} }, notices: {}, compaction: {} },
  plan: {},
  subagents: {},
  elicitation: { form: {} },
};

const NO_CAPABILITIES: ClientCapabilities = {};

const CANCELLED_PERMISSION: RequestPermissionResponse = {
  outcome: { outcome: 'cancelled' },
};

interface Harness {
  agent: ClientContext;
  updates: SessionNotification[];
  permissionRequests: RequestPermissionRequest[];
  fakes: FakeAgent[];
  close: () => void;
}

function makeHarness(
  configureFake: (props: FakeAgentProps) => FakeAgentProps = fake => ({
    ...fake,
    script: ['Hello'],
  }),
  answerPermission: (
    request: RequestPermissionRequest
  ) => RequestPermissionResponse = () => CANCELLED_PERMISSION
): Harness {
  const fakes: FakeAgent[] = [];
  const v1 = new AcpV1({
    agentFactory: factoryProps => {
      const fake = new FakeAgent({
        ...factoryProps,
        ...configureFake(factoryProps),
      });
      fakes.push(fake);
      return fake as never;
    },
  });

  const updates: SessionNotification[] = [];
  const clientApp = client({ name: 'test-client' });
  clientApp.onNotification('session/update', ctx => {
    updates.push(ctx.params);
  });
  const permissionRequests: RequestPermissionRequest[] = [];
  clientApp.onRequest('session/request_permission', ctx => {
    permissionRequests.push(ctx.params);
    return answerPermission(ctx.params);
  });

  const pipe = connectOverPipe(v1, clientApp);

  return {
    agent: pipe.connection.agent,
    updates,
    permissionRequests,
    fakes,
    close: pipe.close,
  };
}

async function initialize(
  agent: ClientContext,
  clientCapabilities: ClientCapabilities = ALL_CAPABILITIES
): Promise<InitializeResponse> {
  return agent.request('initialize', {
    protocolVersion: 1,
    clientInfo: { name: 'test-client', version: '1.0.0' },
    clientCapabilities,
  });
}

async function newSession(agent: ClientContext): Promise<string> {
  const response = await agent.request('session/new', {
    cwd: TEST_CWD,
    mcpServers: [],
  });
  return response.sessionId;
}

async function prompt(agent: ClientContext, sessionId: string): Promise<void> {
  await agent.request('session/prompt', {
    sessionId,
    prompt: [{ type: 'text', text: 'hi' }],
  });
}

type V1Update = SessionNotification['update'];

function updatesOfKind<K extends V1Update['sessionUpdate']>(
  updates: SessionNotification[],
  kind: K
): Array<Extract<V1Update, { sessionUpdate: K }>> {
  return updates
    .filter(update => update.update.sessionUpdate === kind)
    .map(update => update.update as Extract<V1Update, { sessionUpdate: K }>);
}

/** A tool-call lifecycle message as core emits it: start (`loading: true`)
 *  followed by completion, both sharing one per-call id. */
function toolCallMessage(props: {
  id: string;
  content: string;
  loading: boolean;
  toolCallId?: string;
  parts?: ToolCallMessage['parts'];
}): ToolCallMessage {
  return {
    type: MessageType.TOOL_CALL,
    id: props.id,
    toolCallId: props.toolCallId ?? 'read_file',
    content: props.content,
    loading: props.loading,
    ...(props.parts === undefined ? {} : { parts: props.parts }),
  };
}

function requireFake(fakes: FakeAgent[]): FakeAgent {
  const fake = fakes[0];
  if (!fake) throw new Error('fake agent was not created');
  return fake;
}

function fakeChild(overrides: Partial<FakeSubagent> = {}): FakeSubagent {
  return {
    title: 'Research task',
    goal: 'find the answer',
    ...overrides,
  };
}

function approvalRequest(
  toolCallId: string
): NonNullable<FakeAgentProps['inputRequest']> {
  return {
    title: 'Approval required',
    toolCallId,
    options: [
      { label: 'Approve', value: ToolSelectionOption.ALLOW },
      { label: 'Always approve', value: ToolSelectionOption.ALWAYS_ALLOW },
      { label: 'Deny', value: ToolSelectionOption.DENY },
    ],
  };
}

describe('ACP v1 initialize', () => {
  it('echoes protocol version 1 with the v1 capability shapes', async () => {
    const { agent, close } = makeHarness();

    const response = await initialize(agent);

    expect(response).toEqual({
      protocolVersion: 1,
      agentCapabilities: {
        promptCapabilities: { image: true },
        mcpCapabilities: { http: true, sse: true },
      },
      agentInfo: {
        name: AgentMetadata.NAME,
        title: AgentMetadata.TITLE,
        version: packageManifest.version,
      },
      authMethods: [],
    });
    close();
  });

  it('logs the raw client info and capabilities for live debugging', async () => {
    const { agent, close } = makeHarness();

    await initialize(agent);

    const logOutput = fakeFs.files.get(getApplicationLogFilePath()) ?? '';
    expect(logOutput).toContain('client={"name":"test-client"');
    expect(logOutput).toContain('clientCapabilities=');
    close();
  });
});

describe('ACP v1 session/new', () => {
  it('keys the config options by id', async () => {
    const { agent, close } = makeHarness();

    await initialize(agent);
    const response = await agent.request('session/new', {
      cwd: TEST_CWD,
      mcpServers: [],
    });

    expect(response.configOptions?.map(option => option.id)).toEqual([
      'model',
      'reasoning_effort',
      'auto_approve',
    ]);
    close();
  });

  it('sends the first command list as an update without a type field', async () => {
    const { agent, updates, close } = makeHarness(fake => ({
      ...fake,
      skills: [
        makeSkill({ name: 'tdd' }),
        makeSkill({ name: 'always-on', inclusion: SkillInclusion.ALWAYS }),
      ],
    }));

    await initialize(agent);
    updates.length = 0;
    await newSession(agent);

    expect(updatesOfKind(updates, 'available_commands_update')).toEqual([
      {
        sessionUpdate: 'available_commands_update',
        availableCommands: [
          { name: 'clear', description: 'Clears the context window' },
          {
            name: 'compact',
            description:
              'Summarizes the conversation to free context window space',
          },
          { name: 'effort', description: 'Cycles the reasoning effort level' },
          {
            name: 'model',
            description: 'Selects the model used for inference',
          },
          { name: 'tdd', description: 'Description of tdd' },
        ],
      },
    ]);
    close();
  });

  it('lists live sessions', async () => {
    const { agent, close } = makeHarness();

    await initialize(agent);
    const sessionId = await newSession(agent);
    const response = await agent.request('session/list', {});

    expect(response.sessions).toEqual([{ sessionId, cwd: TEST_CWD }]);
    close();
  });
});

describe('ACP v1 session info', () => {
  it('delivers the agent conversation summary as a session_info_update', async () => {
    const { agent, updates, fakes, close } = makeHarness();

    await initialize(agent);
    await newSession(agent);
    updates.length = 0;
    requireFake(fakes).emit(
      AgentEvents.CONVERSATION_SUMMARY,
      'Fix the flaky login test'
    );

    await vi.waitFor(() =>
      expect(updatesOfKind(updates, 'session_info_update')).toEqual([
        {
          sessionUpdate: 'session_info_update',
          title: 'Fix the flaky login test',
        },
      ])
    );
    close();
  });

  it('sends no session_info_update before the summary exists', async () => {
    const { agent, updates, close } = makeHarness();

    await initialize(agent);
    await newSession(agent);

    expect(updatesOfKind(updates, 'session_info_update')).toEqual([]);
    close();
  });
});

describe('ACP v1 config options', () => {
  it('advertises auto_approve as a boolean for a boolean-capable client', async () => {
    const { agent, close } = makeHarness();

    await initialize(agent);
    const response = await agent.request('session/new', {
      cwd: TEST_CWD,
      mcpServers: [],
    });

    expect(response.configOptions).toContainEqual({
      type: 'boolean',
      id: 'auto_approve',
      name: 'Auto-approve',
      description: 'Run tool calls without asking for approval.',
      currentValue: false,
    });
    close();
  });

  it('falls back to an off/on select for a client without the boolean capability', async () => {
    const { agent, close } = makeHarness();
    const capabilities: ClientCapabilities = {
      session: { configOptions: {} },
    };

    await initialize(agent, capabilities);
    const response = await agent.request('session/new', {
      cwd: TEST_CWD,
      mcpServers: [],
    });

    expect(response.configOptions).toContainEqual({
      type: 'select',
      id: 'auto_approve',
      name: 'Auto-approve',
      description: 'Run tool calls without asking for approval.',
      currentValue: 'off',
      options: [
        { value: 'off', name: 'Off' },
        { value: 'on', name: 'On' },
      ],
    });
    close();
  });

  it('applies a boolean set from a boolean-capable client', async () => {
    const { agent, fakes, close } = makeHarness();

    await initialize(agent);
    const sessionId = await newSession(agent);
    const response = await agent.request('session/set_config_option', {
      sessionId,
      configId: 'auto_approve',
      type: 'boolean',
      value: true,
    });

    expect(requireFake(fakes).autoApprove).toBe(true);
    expect(response.configOptions).toContainEqual({
      type: 'boolean',
      id: 'auto_approve',
      name: 'Auto-approve',
      description: 'Run tool calls without asking for approval.',
      currentValue: true,
    });
    close();
  });

  it('maps the select fallback values back to the boolean', async () => {
    const { agent, fakes, close } = makeHarness();
    const capabilities: ClientCapabilities = {
      session: { configOptions: {} },
    };

    await initialize(agent, capabilities);
    const sessionId = await newSession(agent);
    const response = await agent.request('session/set_config_option', {
      sessionId,
      configId: 'auto_approve',
      value: 'on',
    });

    expect(requireFake(fakes).autoApprove).toBe(true);
    expect(response.configOptions).toContainEqual({
      type: 'select',
      id: 'auto_approve',
      name: 'Auto-approve',
      description: 'Run tool calls without asking for approval.',
      currentValue: 'on',
      options: [
        { value: 'off', name: 'Off' },
        { value: 'on', name: 'On' },
      ],
    });
    close();
  });

  it('rejects a select fallback value the boolean option does not offer', async () => {
    const { agent, close } = makeHarness();
    const capabilities: ClientCapabilities = {
      session: { configOptions: {} },
    };

    await initialize(agent, capabilities);
    const sessionId = await newSession(agent);

    await expect(
      agent.request('session/set_config_option', {
        sessionId,
        configId: 'auto_approve',
        value: 'sometimes',
      })
    ).rejects.toMatchObject({ code: -32602 });
    close();
  });

  it('sends config_option_update with id-keyed options when the capability is advertised', async () => {
    const { agent, updates, close } = makeHarness();

    await initialize(agent);
    const sessionId = await newSession(agent);
    updates.length = 0;
    await agent.request('session/set_config_option', {
      sessionId,
      configId: 'reasoning_effort',
      value: 'high',
    });

    const configUpdates = updatesOfKind(updates, 'config_option_update');
    expect(configUpdates).toHaveLength(1);
    expect(configUpdates[0]?.configOptions).toContainEqual(
      expect.objectContaining({
        type: 'select',
        id: 'reasoning_effort',
        name: 'Reasoning effort',
        category: 'thought_level',
        currentValue: 'high',
      })
    );
    close();
  });

  it('sends no config_option_update when the capability is not advertised', async () => {
    const { agent, updates, close } = makeHarness();

    await initialize(agent, NO_CAPABILITIES);
    const sessionId = await newSession(agent);
    updates.length = 0;
    await agent.request('session/set_config_option', {
      sessionId,
      configId: 'reasoning_effort',
      value: 'high',
    });

    expect(updatesOfKind(updates, 'config_option_update')).toEqual([]);
    close();
  });
});

describe('ACP v1 session/prompt', () => {
  it('resolves with the stop reason at turn completion', async () => {
    const { agent, updates, close } = makeHarness();

    await initialize(agent);
    const sessionId = await newSession(agent);

    const response = await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'hi' }],
    });

    expect(response).toEqual({ stopReason: 'end_turn' });
    expect(updatesOfKind(updates, 'agent_message_chunk')).toEqual([
      {
        sessionUpdate: 'agent_message_chunk',
        messageId: expect.any(String),
        content: { type: 'text', text: 'Hello' },
      },
    ]);
    close();
  });

  it('surfaces a failed turn as a JSON-RPC error response', async () => {
    const { agent, close } = makeHarness(() => ({
      failure: 'boom',
    }));

    await initialize(agent);
    const sessionId = await newSession(agent);

    await expect(
      agent.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: 'hi' }],
      })
    ).rejects.toMatchObject({ code: -32603, message: 'Internal error: boom' });
    close();
  });

  it('rejects unsupported prompt content blocks', async () => {
    const { agent, close } = makeHarness();

    await initialize(agent);
    const sessionId = await newSession(agent);

    await expect(
      agent.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'image', data: '', mimeType: 'image/png' }],
      })
    ).rejects.toMatchObject({ code: -32602 });
    close();
  });

  it('resolves a cancelled running turn with stopReason cancelled', async () => {
    const { agent, fakes, close } = makeHarness(() => ({ hold: true }));

    await initialize(agent);
    const sessionId = await newSession(agent);

    const pending = agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'hi' }],
    });
    await vi.waitFor(() => expect(requireFake(fakes).streaming).toBe(true));
    await agent.notify('session/cancel', { sessionId });

    await expect(pending).resolves.toEqual({ stopReason: 'cancelled' });
    close();
  });

  it('resolves prompts queued behind a cancelled turn as cancelled', async () => {
    const { agent, fakes, close } = makeHarness(() => ({ hold: true }));

    await initialize(agent);
    const sessionId = await newSession(agent);

    const first = agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'first' }],
    });
    await vi.waitFor(() => expect(requireFake(fakes).streaming).toBe(true));
    const second = agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'second' }],
    });
    await agent.notify('session/cancel', { sessionId });

    await expect(first).resolves.toEqual({ stopReason: 'cancelled' });
    await expect(second).resolves.toEqual({ stopReason: 'cancelled' });
    close();
  });

  it('rejects a prompt for an unknown session', async () => {
    const { agent, close } = makeHarness();

    await initialize(agent);

    await expect(
      agent.request('session/prompt', {
        sessionId: 'unknown',
        prompt: [{ type: 'text', text: 'hi' }],
      })
    ).rejects.toMatchObject({ code: -32002 });
    close();
  });
});

describe('ACP v1 tool calls', () => {
  it('announces the first message as tool_call and patches afterwards', async () => {
    const { agent, updates, close } = makeHarness(fake => ({
      ...fake,
      script: [],
      tools: [
        toolCallMessage({
          id: 'call-1',
          content: 'reading file',
          loading: true,
        }),
        toolCallMessage({
          id: 'call-1',
          content: '1 line read',
          loading: false,
        }),
      ],
    }));

    await initialize(agent);
    const sessionId = await newSession(agent);
    await prompt(agent, sessionId);

    expect(updatesOfKind(updates, 'tool_call')).toEqual([
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'call-1',
        title: 'reading file',
        name: 'Read file',
        kind: 'read',
        status: 'pending',
      },
    ]);
    expect(updatesOfKind(updates, 'tool_call_update')).toEqual([
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call-1',
        status: 'completed',
        content: [
          {
            type: 'content',
            content: { type: 'text', text: '1 line read' },
          },
        ],
      },
    ]);
    close();
  });

  it('emits one flat diff block per file part', async () => {
    const { agent, updates, close } = makeHarness(fake => ({
      ...fake,
      script: [],
      tools: [
        toolCallMessage({
          id: 'call-1',
          content: 'edited two files',
          loading: false,
          parts: [
            makeDiffMessagePart('src/a.ts', 'old contents', 'new contents'),
            makeDiffMessagePart('src/b.ts', '', 'fresh contents'),
          ],
        }),
      ],
    }));

    await initialize(agent);
    const sessionId = await newSession(agent);
    await prompt(agent, sessionId);

    expect(updatesOfKind(updates, 'tool_call')).toEqual([
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'call-1',
        title: 'edited two files',
        name: 'Read file',
        kind: 'read',
        status: 'completed',
        content: [
          {
            type: 'content',
            content: { type: 'text', text: 'edited two files' },
          },
          {
            type: 'diff',
            path: 'src/a.ts',
            oldText: 'old contents',
            newText: 'new contents',
          },
          { type: 'diff', path: 'src/b.ts', newText: 'fresh contents' },
        ],
      },
    ]);
    // A one-shot completed call is announced and completed in one message.
    expect(updatesOfKind(updates, 'tool_call_update')).toEqual([]);
    close();
  });
});

describe('ACP v1 capability gating', () => {
  it('delivers notices to a client that advertised session.notices', async () => {
    const { agent, updates, close } = makeHarness(fake => ({
      ...fake,
      script: [],
      compaction: 'failed',
    }));

    await initialize(agent);
    const sessionId = await newSession(agent);
    await prompt(agent, sessionId);

    expect(updatesOfKind(updates, 'notice')).toEqual([
      {
        sessionUpdate: 'notice',
        severity: 'error',
        title: 'Context compaction failed: boom',
      },
    ]);
    close();
  });

  it('suppresses notices for a client that did not advertise session.notices', async () => {
    const { agent, updates, close } = makeHarness(fake => ({
      ...fake,
      script: [],
      compaction: 'failed',
    }));

    await initialize(agent, NO_CAPABILITIES);
    const sessionId = await newSession(agent);
    await prompt(agent, sessionId);

    expect(updatesOfKind(updates, 'notice')).toEqual([]);
    close();
  });

  it('delivers compaction updates to a client that advertised session.compaction', async () => {
    const { agent, updates, close } = makeHarness(fake => ({
      ...fake,
      script: [],
      compaction: 'succeeded',
    }));

    await initialize(agent);
    const sessionId = await newSession(agent);
    await prompt(agent, sessionId);

    expect(
      updatesOfKind(updates, 'compaction_update').map(update => update.status)
    ).toEqual(['in_progress', 'completed']);
    close();
  });

  it('suppresses compaction updates for a client without session.compaction', async () => {
    const { agent, updates, close } = makeHarness(fake => ({
      ...fake,
      script: [],
      compaction: 'succeeded',
    }));

    await initialize(agent, NO_CAPABILITIES);
    const sessionId = await newSession(agent);
    await prompt(agent, sessionId);

    expect(updatesOfKind(updates, 'compaction_update')).toEqual([]);
    close();
  });

  it('uses plan_update and plan_removed for a client that advertised plan', async () => {
    const { agent, updates, close } = makeHarness(fake => ({
      ...fake,
      script: [],
      deferred: [
        {
          read_file: {
            goal: 'read the file',
            status: DeferredTaskStatus.RUNNING,
          },
        },
      ],
    }));

    await initialize(agent);
    const sessionId = await newSession(agent);
    await prompt(agent, sessionId);

    expect(updatesOfKind(updates, 'plan_update')).toEqual([
      {
        sessionUpdate: 'plan_update',
        plan: {
          type: 'items',
          planId: 'deferred-batch',
          entries: [
            {
              content: 'read the file',
              priority: 'medium',
              status: 'in_progress',
            },
          ],
        },
      },
    ]);
    expect(updatesOfKind(updates, 'plan_removed')).toEqual([
      { sessionUpdate: 'plan_removed', planId: 'deferred-batch' },
    ]);
    expect(updatesOfKind(updates, 'plan')).toEqual([]);
    close();
  });

  it('uses the plain plan variant for a client without the plan capability', async () => {
    const { agent, updates, close } = makeHarness(fake => ({
      ...fake,
      script: [],
      deferred: [
        {
          read_file: {
            goal: 'read the file',
            status: DeferredTaskStatus.RUNNING,
          },
        },
      ],
    }));

    await initialize(agent, NO_CAPABILITIES);
    const sessionId = await newSession(agent);
    await prompt(agent, sessionId);

    expect(updatesOfKind(updates, 'plan')).toEqual([
      {
        sessionUpdate: 'plan',
        entries: [
          {
            content: 'read the file',
            priority: 'medium',
            status: 'in_progress',
          },
        ],
      },
      { sessionUpdate: 'plan', entries: [] },
    ]);
    expect(updatesOfKind(updates, 'plan_update')).toEqual([]);
    expect(updatesOfKind(updates, 'plan_removed')).toEqual([]);
    close();
  });
});

describe('ACP v1 subagents gating', () => {
  it('announces the child and presents the delegating call with session content', async () => {
    const child = fakeChild({ sessionId: 'child-1' });
    const { agent, updates, close } = makeHarness(fake => ({
      ...fake,
      script: [],
      subagents: [child],
    }));

    await initialize(agent);
    const sessionId = await newSession(agent);
    await prompt(agent, sessionId);

    expect(updatesOfKind(updates, 'subagent_update')).toEqual([
      {
        sessionUpdate: 'subagent_update',
        sessionId: 'child-1',
        title: 'Research task',
        description: 'find the answer',
        state: { state: 'running' },
      },
      {
        sessionUpdate: 'subagent_update',
        sessionId: 'child-1',
        title: 'Research task',
        description: 'find the answer',
        state: { state: 'idle', stopReason: 'end_turn' },
      },
    ]);
    expect(updatesOfKind(updates, 'tool_call')).toEqual([
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'delegate-call-1',
        title: 'Delegate Task',
        name: 'Delegate Task',
        kind: 'think',
        status: 'in_progress',
        content: [{ type: 'session', sessionId: 'child-1' }],
      },
    ]);
    close();
  });

  it('routes a child permission request to the child session', async () => {
    const child = fakeChild({
      sessionId: 'child-1',
      request: {
        title: 'Approval required',
        toolCallId: 'child-call-1',
        options: [
          { label: 'Approve', value: ToolSelectionOption.ALLOW },
          { label: 'Deny', value: ToolSelectionOption.DENY },
        ],
      },
    });
    const { agent, updates, permissionRequests, close } = makeHarness(
      fake => ({ ...fake, script: [], subagents: [child] }),
      () => ({ outcome: { outcome: 'selected', optionId: 'allow' } })
    );

    await initialize(agent);
    const sessionId = await newSession(agent);
    await prompt(agent, sessionId);

    expect(permissionRequests).toHaveLength(1);
    expect(permissionRequests[0]?.sessionId).toBe('child-1');
    expect(child.answers).toEqual([
      { label: 'Approve', value: ToolSelectionOption.ALLOW },
    ]);
    expect(updatesOfKind(updates, 'subagent_update').length).toBeGreaterThan(0);
    close();
  });

  it('suppresses child announcements and session content for a client without subagents', async () => {
    const child = fakeChild({ sessionId: 'child-1' });
    const { agent, updates, close } = makeHarness(fake => ({
      ...fake,
      script: [],
      subagents: [child],
    }));

    await initialize(agent, NO_CAPABILITIES);
    const sessionId = await newSession(agent);
    await prompt(agent, sessionId);

    expect(updatesOfKind(updates, 'subagent_update')).toEqual([]);
    expect(updatesOfKind(updates, 'tool_call')).toEqual([]);
    close();
  });

  it('presents a child permission request on the parent session for a client without subagents', async () => {
    const child = fakeChild({
      sessionId: 'child-1',
      request: {
        title: 'Approval required',
        toolCallId: 'child-call-1',
        options: [
          { label: 'Approve', value: ToolSelectionOption.ALLOW },
          { label: 'Deny', value: ToolSelectionOption.DENY },
        ],
      },
    });
    const { agent, permissionRequests, close } = makeHarness(fake => ({
      ...fake,
      script: [],
      subagents: [child],
    }));

    await initialize(agent, NO_CAPABILITIES);
    const sessionId = await newSession(agent);
    await prompt(agent, sessionId);

    expect(permissionRequests).toHaveLength(1);
    expect(permissionRequests[0]?.sessionId).toBe(sessionId);
    close();
  });
});

describe('ACP v1 permission payload', () => {
  it('carries the announced tool call as the full ToolCallUpdate', async () => {
    const { agent, permissionRequests, close } = makeHarness(fake => ({
      ...fake,
      script: [],
      inputRequest: approvalRequest('call-1'),
    }));

    await initialize(agent);
    const sessionId = await newSession(agent);
    await prompt(agent, sessionId);

    expect(permissionRequests).toEqual([
      {
        sessionId,
        toolCall: {
          toolCallId: 'call-1',
          status: 'pending',
          name: 'Read file',
          kind: 'read',
          title: 'run ls',
        },
        options: [
          { optionId: 'allow', name: 'Approve', kind: 'allow_once' },
          {
            optionId: 'always-allow',
            name: 'Always approve',
            kind: 'allow_always',
          },
          { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
        ],
      },
    ]);
    close();
  });

  it('carries the request title when nothing was announced yet', async () => {
    const { agent, permissionRequests, close } = makeHarness(fake => ({
      ...fake,
      script: [],
      inputRequestAtStart: approvalRequest('call-1'),
    }));

    await initialize(agent);
    const sessionId = await newSession(agent);
    await prompt(agent, sessionId);

    expect(permissionRequests).toEqual([
      {
        sessionId,
        toolCall: {
          toolCallId: 'call-1',
          status: 'pending',
          title: 'Approval required',
        },
        options: [
          { optionId: 'allow', name: 'Approve', kind: 'allow_once' },
          {
            optionId: 'always-allow',
            name: 'Always approve',
            kind: 'allow_always',
          },
          { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
        ],
      },
    ]);
    close();
  });
});

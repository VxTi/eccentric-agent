import {
  client,
  type AnyMessage,
  type ClientApp,
  type ClientContext,
  type ContentBlock,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type TextContent,
  type UpdateSessionNotification,
} from '@agentclientprotocol/sdk/experimental/v2';
import {
  type Agent,
  AgentEvents,
  getApplicationLogFilePath,
  getSessionLogFilePath,
  ReasoningEffort,
  SkillInclusion,
  ToolSelectionOption,
} from '@eccentric-agent/core';
import {
  type Message,
  MessageType,
  DeferredTaskStatus,
} from '@eccentric-agent/utils';
import { makeSkill } from '@eccentric-agent/core/__testutils__/agent-fixtures';
import {
  FakeAgent,
  type FakeAgentProps,
} from '@eccentric-agent/core/__testutils__/fake-agent';
import { fakeFs } from '@eccentric-agent/utils/__testutils__/fake-fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import packageManifest from '../../package.json';
import { AcpV2 } from './acp';
import {
  teardownApplicationLogFixture,
  useApplicationLogFixture,
} from '../__testutils__';

vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const { fakeNodeFsModule } =
    await import('@eccentric-agent/utils/__testutils__/fake-fs');
  return fakeNodeFsModule(actual);
});

const TEST_CWD = '/tmp/acp-test-cwd';

beforeEach(useApplicationLogFixture);
afterEach(teardownApplicationLogFixture);

interface Harness {
  acp: AcpV2;
  agent: ClientContext;
  updates: UpdateSessionNotification[];
  permissionRequests: RequestPermissionRequest[];
  fakes: FakeAgent[];
  props: Array<{ cwd: string; signal: AbortSignal }>;
  close: () => void;
}

// Manually pumped pipe instead of two TransformStreams: a TransformStream
// side stays open when the peer connection closes, so a dropped client could
// never be simulated. Ending the agent's incoming stream is what a real
// transport does when the client disconnects.
function connectOverPipe(
  acp: AcpV2,
  clientApp: ClientApp
): { agent: ClientContext; close: () => void } {
  let agentInputController!: ReadableStreamDefaultController<AnyMessage>;
  const agentInput = new ReadableStream<AnyMessage>({
    start: controller => {
      agentInputController = controller;
    },
  });
  const clientInput = new TransformStream<AnyMessage, AnyMessage>();
  const clientInputWriter = clientInput.writable.getWriter();
  const agentOutput = new WritableStream<AnyMessage>({
    write: chunk => clientInputWriter.write(chunk),
  });
  const clientOutput = new WritableStream<AnyMessage>({
    write: chunk => agentInputController.enqueue(chunk),
  });
  acp.connect({ writable: agentOutput, readable: agentInput });
  const connection = clientApp.connect({
    writable: clientOutput,
    readable: clientInput.readable,
  });
  return {
    agent: connection.agent,
    close: () => {
      try {
        agentInputController.close();
      } catch {
        // The agent may already have torn this pipe down (e.g. the
        // single-client refusal closes the connection at connect time).
      }
    },
  };
}

const CANCELLED_PERMISSION: RequestPermissionResponse = {
  outcome: { outcome: 'cancelled' },
};

function makeHarness(
  configureFake: (props: FakeAgentProps) => FakeAgentProps = fake => ({
    ...fake,
    script: ['Hello', ', ', 'world'],
  }),
  answerPermission: (
    request: RequestPermissionRequest
  ) => RequestPermissionResponse = () => CANCELLED_PERMISSION
): Harness {
  const fakes: FakeAgent[] = [];
  const props: Array<{ cwd: string; signal: AbortSignal }> = [];
  const acp = new AcpV2({
    agentFactory: factoryProps => {
      const fake = new FakeAgent(configureFake(factoryProps));
      fakes.push(fake);
      props.push({ cwd: factoryProps.cwd, signal: factoryProps.signal });
      return fake as unknown as Agent;
    },
  });

  const updates: UpdateSessionNotification[] = [];
  const clientApp = client({ name: 'test-client' });
  clientApp.onNotification('session/update', ctx => {
    updates.push(ctx.params);
  });
  const permissionRequests: RequestPermissionRequest[] = [];
  clientApp.onRequest('session/request_permission', ctx => {
    permissionRequests.push(ctx.params);
    return answerPermission(ctx.params);
  });

  const pipe = connectOverPipe(acp, clientApp);

  return {
    acp,
    agent: pipe.agent,
    updates,
    permissionRequests,
    fakes,
    props,
    close: pipe.close,
  };
}

async function initialize(agent: ClientContext): Promise<void> {
  await agent.request('initialize', {
    protocolVersion: 2,
    info: { name: 'test-client', version: '1.0.0' },
  });
}

async function newSession(agent: ClientContext): Promise<string> {
  const response = await agent.request('session/new', {
    cwd: TEST_CWD,
    mcpServers: [],
  });
  return response.sessionId;
}

type MessageChunkUpdate = Extract<
  UpdateSessionNotification['update'],
  { sessionUpdate: 'agent_message_chunk' }
>;

type StateUpdateUpdate = Extract<
  UpdateSessionNotification['update'],
  { sessionUpdate: 'state_update' }
>;

function stateUpdatesOf(
  updates: UpdateSessionNotification[],
  sessionId: string
): StateUpdateUpdate[] {
  return updates
    .filter(update => update.sessionId === sessionId)
    .map(update => update.update)
    .filter(
      (update): update is StateUpdateUpdate =>
        update.sessionUpdate === 'state_update'
    );
}

/** The insertion ack resolves before the turn finishes: the turn's last
 *  update is its final idle snapshot, so waiting for it keeps assertions
 *  about the turn's traffic deterministic. */
async function awaitTurnEnd(
  updates: UpdateSessionNotification[],
  sessionId: string
): Promise<void> {
  await vi.waitFor(() =>
    expect(stateUpdatesOf(updates, sessionId).at(-1)?.state).toBe('idle')
  );
}

// The v2 union keeps unknown future variants with index signatures, which
// defeats narrowing on the discriminants; these casts name the variant the
// agent actually sends.
function textOfChunk(chunk: MessageChunkUpdate): string | undefined {
  if (chunk.content.type !== 'text') return undefined;
  return (chunk.content as TextContent).text;
}

type NoticeUpdate = Extract<
  UpdateSessionNotification['update'],
  { sessionUpdate: 'notice' }
>;

function noticesOf(updates: UpdateSessionNotification[]): NoticeUpdate[] {
  return updates
    .filter(update => update.update.sessionUpdate === 'notice')
    .map(update => update.update as NoticeUpdate);
}

function textChunksOf(updates: UpdateSessionNotification[]): string[] {
  return updates.flatMap(update => {
    if (update.update.sessionUpdate !== 'agent_message_chunk') return [];
    const text = textOfChunk(update.update as MessageChunkUpdate);
    return text === undefined ? [] : [text];
  });
}

function toolUpdatesOf(updates: UpdateSessionNotification[]) {
  return updates
    .map(update => update.update)
    .filter(
      (update): update is Extract<typeof update, { toolCallId: string }> =>
        'toolCallId' in update
    );
}

/** A tool-call lifecycle message as core emits it: start (`loading: true`)
 *  followed by completion, both sharing one per-call id. */
function toolCallMessage(props: {
  id: string;
  content: string;
  loading: boolean;
  failure?: boolean;
  toolCallId?: string;
}): Message {
  return {
    type: MessageType.TOOL_CALL,
    id: props.id,
    toolCallId: props.toolCallId ?? 'read_file',
    content: props.content,
    loading: props.loading,
    failure: props.failure,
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

function requireFake(fakes: FakeAgent[]): FakeAgent {
  const fake = fakes[0];
  if (!fake) throw new Error('fake agent was not created');
  return fake;
}

function unsupportedBlock(type: 'image' | 'audio' | 'resource'): ContentBlock {
  switch (type) {
    case 'image':
      return { type, data: '', mimeType: 'image/png' };
    case 'audio':
      return { type, data: '', mimeType: 'audio/wav' };
    case 'resource':
      return {
        type,
        resource: { text: 'contents', uri: 'file:///tmp/notes.md' },
      };
  }
}

/** Builds a non-forwardable message of the given type; only TOOL_CALL and
 *  DEFERRED_TASK carry extra required fields, so they are filled in here. */
function noiseMessage(
  type: MessageType,
  id: string,
  content: string | undefined
): Message {
  if (type === MessageType.TOOL_CALL)
    return { type, id, content: content ?? '', toolCallId: 'read_file' };
  if (type === MessageType.DEFERRED_TASK)
    return {
      type,
      id,
      deferredTasks: {
        read_file: {
          goal: 'read the file',
          status: DeferredTaskStatus.RUNNING,
        },
      },
    };
  return { type, id, content: content ?? '' };
}

describe('ACP.initialize', () => {
  it('responds with the protocol version, agent info and no auth methods', async () => {
    const { agent, close } = makeHarness();

    const response = await agent.request('initialize', {
      protocolVersion: 2,
      info: { name: 'test-client', version: '1.0.0' },
    });

    expect(response.protocolVersion).toBe(2);
    expect(response.info.name).toBe('eccentric-agent');
    expect(response.info.title).toBe('Eccentric Agent');
    expect(response.capabilities?.session?.prompt).toEqual({ image: {} });
    expect(response.capabilities?.session?.mcp).toEqual({
      stdio: {},
      http: {},
    });
    expect(response.authMethods).toEqual([]);
    close();
  });

  it('reports the acp package version as the agent version', async () => {
    const { agent, close } = makeHarness();

    const response = await agent.request('initialize', {
      protocolVersion: 2,
      info: { name: 'test-client', version: '1.0.0' },
    });

    expect(response.info.version).toBe(packageManifest.version);
    close();
  });

  it('rejects other requests until initialize succeeds', async () => {
    const { agent, close } = makeHarness();

    await expect(
      agent.request('session/new', { cwd: TEST_CWD, mcpServers: [] })
    ).rejects.toMatchObject({ code: -32600 });

    close();
  });
});

describe('ACP.session/new', () => {
  it('returns the fake agent sessionId and creates it with the requested cwd', async () => {
    const { agent, fakes, props, close } = makeHarness();
    await initialize(agent);

    const sessionId = await newSession(agent);

    expect(sessionId).toBe(requireFake(fakes).sessionId);
    expect(props).toHaveLength(1);
    expect(props[0]?.cwd).toBe(TEST_CWD);
    expect(props[0]?.signal).toBeInstanceOf(AbortSignal);
    expect(props[0]?.signal.aborted).toBe(false);
    close();
  });
});

describe('ACP session info', () => {
  function sessionInfoUpdatesOf(
    updates: UpdateSessionNotification[]
  ): Array<
    Extract<
      UpdateSessionNotification['update'],
      { sessionUpdate: 'session_info_update' }
    >
  > {
    return updates
      .filter(update => update.update.sessionUpdate === 'session_info_update')
      .map(
        update =>
          update.update as Extract<
            UpdateSessionNotification['update'],
            { sessionUpdate: 'session_info_update' }
          >
      );
  }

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
      expect(sessionInfoUpdatesOf(updates)).toEqual([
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

    expect(sessionInfoUpdatesOf(updates)).toEqual([]);
    close();
  });
});

describe('ACP.session/prompt', () => {
  it('acknowledges the prompt with a messageId and streams assistant output as diffs, not cumulative content', async () => {
    const { agent, updates, close } = makeHarness();
    await initialize(agent);
    const sessionId = await newSession(agent);

    const response = await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'hi' }],
    });
    await awaitTurnEnd(updates, sessionId);

    expect(response.messageId).toBeTruthy();
    expect(textChunksOf(updates)).toEqual(['Hello', ', ', 'world']);
    expect(textChunksOf(updates).join('')).toBe('Hello, world');
    close();
  });

  it('joins the text blocks of a prompt into the submitted message', async () => {
    const { agent, fakes, updates, close } = makeHarness();
    await initialize(agent);
    const sessionId = await newSession(agent);

    await agent.request('session/prompt', {
      sessionId,
      prompt: [
        { type: 'text', text: 'first part' },
        { type: 'text', text: 'second part' },
      ],
    });
    await awaitTurnEnd(updates, sessionId);

    expect(requireFake(fakes).received).toEqual(['first part\nsecond part']);
    close();
  });

  it('includes resource_link blocks as link lines in the submitted message', async () => {
    const { agent, fakes, updates, close } = makeHarness();
    await initialize(agent);
    const sessionId = await newSession(agent);

    await agent.request('session/prompt', {
      sessionId,
      prompt: [
        { type: 'text', text: 'look at this' },
        {
          type: 'resource_link',
          uri: 'file:///tmp/notes.md',
          name: 'notes.md',
          title: 'Notes',
        },
      ],
    });
    await awaitTurnEnd(updates, sessionId);

    expect(requireFake(fakes).received).toEqual([
      'look at this\n- [Notes](file:///tmp/notes.md)',
    ]);
    close();
  });

  it('falls back to the name when a resource_link carries no title', async () => {
    const { agent, fakes, updates, close } = makeHarness();
    await initialize(agent);
    const sessionId = await newSession(agent);

    await agent.request('session/prompt', {
      sessionId,
      prompt: [
        {
          type: 'resource_link',
          uri: 'file:///tmp/notes.md',
          name: 'notes.md',
        },
      ],
    });
    await awaitTurnEnd(updates, sessionId);

    expect(requireFake(fakes).received).toEqual([
      '- [notes.md](file:///tmp/notes.md)',
    ]);
    close();
  });

  it.each`
    type
    ${'image'}
    ${'audio'}
    ${'resource'}
  `(
    'rejects an unsupported $type block with invalid params',
    async ({ type }) => {
      const { agent, fakes, close } = makeHarness();
      await initialize(agent);
      const sessionId = await newSession(agent);

      await expect(
        agent.request('session/prompt', {
          sessionId,
          prompt: [unsupportedBlock(type)],
        })
      ).rejects.toMatchObject({
        code: -32602,
        message: expect.stringContaining(type),
      });
      expect(requireFake(fakes).received).toEqual([]);

      close();
    }
  );

  it('keeps the session usable after a rejected prompt', async () => {
    const { agent, fakes, updates, close } = makeHarness();
    await initialize(agent);
    const sessionId = await newSession(agent);

    await expect(
      agent.request('session/prompt', {
        sessionId,
        prompt: [unsupportedBlock('image')],
      })
    ).rejects.toMatchObject({ code: -32602 });

    const response = await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'after the rejection' }],
    });
    await awaitTurnEnd(updates, sessionId);

    expect(response.messageId).toBeTruthy();
    expect(requireFake(fakes).received).toEqual(['after the rejection']);
    close();
  });

  it('passes local file resource_link uris to core as referenced files', async () => {
    const { agent, fakes, updates, close } = makeHarness();
    await initialize(agent);
    const sessionId = await newSession(agent);

    await agent.request('session/prompt', {
      sessionId,
      prompt: [
        { type: 'text', text: 'look at this' },
        {
          type: 'resource_link',
          uri: 'file:///tmp/notes.md',
          name: 'notes.md',
          title: 'Notes',
        },
      ],
    });
    await awaitTurnEnd(updates, sessionId);

    const fake = requireFake(fakes);
    expect(fake.received).toEqual([
      'look at this\n- [Notes](file:///tmp/notes.md)',
    ]);
    expect(fake.receivedFiles).toEqual([['/tmp/notes.md']]);
    close();
  });

  it('keeps a non-file resource_link as a markdown link only', async () => {
    const { agent, fakes, updates, close } = makeHarness();
    await initialize(agent);
    const sessionId = await newSession(agent);

    await agent.request('session/prompt', {
      sessionId,
      prompt: [
        {
          type: 'resource_link',
          uri: 'https://example.com/notes.md',
          name: 'notes.md',
        },
      ],
    });
    await awaitTurnEnd(updates, sessionId);

    const fake = requireFake(fakes);
    expect(fake.received).toEqual([
      '- [notes.md](https://example.com/notes.md)',
    ]);
    expect(fake.receivedFiles).toEqual([[]]);
    close();
  });

  it('labels the chunks of one assistant message with a shared messageId', async () => {
    const { agent, updates, close } = makeHarness();
    await initialize(agent);
    const sessionId = await newSession(agent);

    await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'hi' }],
    });
    await awaitTurnEnd(updates, sessionId);

    const messageIds = new Set(
      updates
        .filter(update => update.update.sessionUpdate === 'agent_message_chunk')
        .map(update => (update.update as MessageChunkUpdate).messageId)
    );
    expect(messageIds.size).toBe(1);
    expect([...messageIds][0]).toBeTruthy();
    close();
  });

  it.each`
    type                         | id          | content
    ${MessageType.USER}          | ${'user-1'} | ${'echoed user text'}
    ${MessageType.TOOL_CALL}     | ${'tool-1'} | ${'reading file'}
    ${MessageType.DEFERRED_TASK} | ${'task-1'} | ${undefined}
  `(
    'ignores a $type message and forwards only agent text',
    async ({ type, id, content }) => {
      const { agent, updates, close } = makeHarness(fake => ({
        ...fake,
        script: ['answer'],
        noise: [noiseMessage(type, id, content)],
      }));
      await initialize(agent);
      const sessionId = await newSession(agent);

      await agent.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: 'hi' }],
      });
      await awaitTurnEnd(updates, sessionId);

      expect(textChunksOf(updates)).toEqual(['answer']);
      close();
    }
  );

  it('forwards tool-call messages as tool_call_update upserts: identity on the first, result on the last', async () => {
    const { agent, updates, close } = makeHarness(fake => ({
      ...fake,
      script: ['done'],
      tools: [
        toolCallMessage({
          id: 'call-1',
          content: 'read AGENTS.md',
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

    const response = await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'hi' }],
    });
    await awaitTurnEnd(updates, sessionId);

    expect(response.messageId).toBeTruthy();
    expect(toolUpdatesOf(updates)).toEqual([
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call-1',
        name: 'Read file',
        kind: 'read',
        title: 'read AGENTS.md',
        status: 'pending',
      },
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

  it('reports a registered tool with no category as the other kind', async () => {
    const { agent, updates, close } = makeHarness(fake => ({
      ...fake,
      script: [],
      tools: [
        toolCallMessage({
          id: 'call-1',
          toolCallId: 'save_memory',
          content: 'saving memory',
          loading: true,
        }),
      ],
    }));
    await initialize(agent);
    const sessionId = await newSession(agent);

    await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'hi' }],
    });
    await awaitTurnEnd(updates, sessionId);

    expect(toolUpdatesOf(updates)[0]).toMatchObject({
      sessionUpdate: 'tool_call_update',
      name: 'Save memory',
      kind: 'other',
      status: 'pending',
    });
    close();
  });

  it('reports a failed tool call with the failed status', async () => {
    const { agent, updates, close } = makeHarness(fake => ({
      ...fake,
      script: ['answer'],
      tools: [
        toolCallMessage({
          id: 'call-1',
          content: 'read AGENTS.md',
          loading: true,
        }),
        toolCallMessage({
          id: 'call-1',
          content: 'permission denied',
          loading: false,
          failure: true,
        }),
      ],
    }));
    await initialize(agent);
    const sessionId = await newSession(agent);

    await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'hi' }],
    });
    await awaitTurnEnd(updates, sessionId);

    const updates1 = toolUpdatesOf(updates);
    expect(updates1.at(-1)).toMatchObject({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call-1',
      status: 'failed',
      content: [
        {
          type: 'content',
          content: { type: 'text', text: 'permission denied' },
        },
      ],
    });
    close();
  });

  it('asks the client for permission on a gated tool call and relays the chosen option', async () => {
    const { agent, fakes, updates, permissionRequests, close } = makeHarness(
      fake => ({
        ...fake,
        tools: [
          toolCallMessage({ id: 'call-1', content: 'run ls', loading: true }),
        ],
        inputRequest: approvalRequest('call-1'),
      }),
      () => ({ outcome: { outcome: 'selected', optionId: 'always-allow' } })
    );
    await initialize(agent);
    const sessionId = await newSession(agent);

    await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'hi' }],
    });
    await awaitTurnEnd(updates, sessionId);

    expect(permissionRequests).toEqual([
      {
        sessionId,
        title: 'Approval required',
        subject: { type: 'tool_call', toolCall: { toolCallId: 'call-1' } },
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
    expect(requireFake(fakes).inputAnswer).toEqual([
      { label: 'Always approve', value: ToolSelectionOption.ALWAYS_ALLOW },
    ]);
    close();
  });

  it('answers a cancelled permission outcome as a cancelled input', async () => {
    const { agent, fakes, updates, close } = makeHarness(fake => ({
      ...fake,
      inputRequest: approvalRequest('call-1'),
    }));
    await initialize(agent);
    const sessionId = await newSession(agent);

    await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'hi' }],
    });
    await awaitTurnEnd(updates, sessionId);

    expect(requireFake(fakes).inputAnswer).toEqual([{ cancelled: true }]);
    close();
  });

  it('cancels an input request that gates no tool call without asking the client', async () => {
    const { agent, fakes, updates, permissionRequests, close } = makeHarness(
      fake => ({
        ...fake,
        inputRequest: { ...approvalRequest('call-1'), toolCallId: undefined },
      })
    );
    await initialize(agent);
    const sessionId = await newSession(agent);

    await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'hi' }],
    });
    await awaitTurnEnd(updates, sessionId);

    expect(permissionRequests).toEqual([]);
    expect(requireFake(fakes).inputAnswer).toEqual([{ cancelled: true }]);
    close();
  });

  it('forwards a generic message as a notice update exactly once even when re-emitted', async () => {
    const notice: Message = {
      type: MessageType.GENERIC,
      id: 'notice-1',
      content: 'mind the gap',
    };
    const { agent, updates, close } = makeHarness(fake => ({
      ...fake,
      script: [],
      noise: [notice, notice],
    }));
    await initialize(agent);
    const sessionId = await newSession(agent);

    await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'hi' }],
    });
    await awaitTurnEnd(updates, sessionId);

    expect(textChunksOf(updates)).toEqual([]);
    expect(
      updates.filter(update => update.update.sessionUpdate === 'notice')
    ).toEqual([
      {
        sessionId,
        update: {
          sessionUpdate: 'notice',
          severity: 'info',
          title: 'mind the gap',
        },
      },
    ]);
    close();
  });

  it('rejects for an unknown session', async () => {
    const { agent, close } = makeHarness();
    await initialize(agent);

    await expect(
      agent.request('session/prompt', {
        sessionId: 'missing-session',
        prompt: [{ type: 'text', text: 'hi' }],
      })
    ).rejects.toMatchObject({ code: -32002 });

    close();
  });

  it('acknowledges a prompt that is interrupted mid-turn', async () => {
    const { agent, fakes, close } = makeHarness(fake => ({
      ...fake,
      hold: true,
    }));
    await initialize(agent);
    const sessionId = await newSession(agent);
    const fake = requireFake(fakes);

    const turn = agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'hi' }],
    });
    await vi.waitFor(() => expect(fake.streaming).toBe(true));
    fake.interrupt();

    const response = await turn;

    expect(response.messageId).toBeTruthy();
    close();
  });

  it('interrupts the running turn on session/cancel and keeps the session usable', async () => {
    const { agent, fakes, props, close } = makeHarness(fake => ({
      ...fake,
      hold: true,
    }));
    await initialize(agent);
    const sessionId = await newSession(agent);
    const fake = requireFake(fakes);
    expect(props).toHaveLength(1);
    const lifetimeSignal = props[0]!.signal;

    const first = agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'first' }],
    });
    await vi.waitFor(() => expect(fake.streaming).toBe(true));
    await agent.notify('session/cancel', { sessionId });

    expect((await first).messageId).toBeTruthy();
    expect(lifetimeSignal.aborted).toBe(false);

    const second = await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'second' }],
    });

    expect(second.messageId).toBeTruthy();
    expect(fake.received).toEqual(['first', 'second']);
    close();
  });

  it('answers a prompt queued behind a held turn with -32800 when the session is cancelled', async () => {
    const { agent, fakes, close } = makeHarness(fake => ({
      ...fake,
      hold: true,
    }));
    await initialize(agent);
    const sessionId = await newSession(agent);
    const fake = requireFake(fakes);

    const first = agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'first' }],
    });
    await vi.waitFor(() => expect(fake.streaming).toBe(true));
    const second = agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'second' }],
    });
    await agent.notify('session/cancel', { sessionId });

    // The inserted prompt resolves with its message id; the queued one was
    // never inserted, so it is answered as a cancelled request.
    await expect(first).resolves.toMatchObject({
      messageId: expect.any(String),
    });
    await expect(second).rejects.toMatchObject({ code: -32800 });
    expect(fake.received).toEqual(['first']);
    close();
  });
});

describe('ACP connection teardown', () => {
  it('aborts session controllers when the client connection drops', async () => {
    const { agent, props, close } = makeHarness();
    await initialize(agent);
    await newSession(agent);
    expect(props).toHaveLength(1);
    const signal = props[0]!.signal;

    close();

    await vi.waitFor(() => expect(signal.aborted).toBe(true));
  });

  it('rejects a second client while the first connection is alive', async () => {
    const { acp, close } = makeHarness();
    const secondClient = client({ name: 'second-client' });
    const secondPipe = connectOverPipe(acp, secondClient);

    await expect(
      secondPipe.agent.request('initialize', {
        protocolVersion: 2,
        info: { name: 'second-client', version: '1.0.0' },
      })
    ).rejects.toThrow();

    secondPipe.close();
    close();
  });
});

describe('ACP logging', () => {
  function logOutput(): string {
    return fakeFs.files.get(getApplicationLogFilePath()) ?? '';
  }

  function sessionLogOutput(sessionId: string): string {
    return fakeFs.files.get(getSessionLogFilePath(sessionId)) ?? '';
  }

  it('logs initialize to the application log and session/new to the session log', async () => {
    const { agent, close } = makeHarness();
    await initialize(agent);

    const sessionId = await newSession(agent);

    expect(logOutput()).toContain(' initialize client=test-client');
    expect(sessionLogOutput(sessionId)).toContain(
      ` session/new cwd=${TEST_CWD} sessionId=${sessionId}`
    );
    close();
  });

  it('logs the prompt block count and the end_turn stop reason to the session log', async () => {
    const { agent, updates, close } = makeHarness();
    await initialize(agent);
    const sessionId = await newSession(agent);

    const response = await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'hi' }],
    });
    await awaitTurnEnd(updates, sessionId);

    expect(response.messageId).toBeTruthy();
    const output = sessionLogOutput(sessionId);
    expect(output).toContain(` session/prompt sessionId=${sessionId} blocks=1`);
    expect(output).toContain(
      ` session/prompt sessionId=${sessionId} stopReason=end_turn`
    );
    close();
  });

  it('logs forwarded tool calls with the tool call id and status to the session log', async () => {
    const { agent, updates, close } = makeHarness(fake => ({
      ...fake,
      script: [],
      tools: [
        toolCallMessage({
          id: 'call-1',
          content: 'read AGENTS.md',
          loading: true,
        }),
      ],
    }));
    await initialize(agent);
    const sessionId = await newSession(agent);

    await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'hi' }],
    });
    await awaitTurnEnd(updates, sessionId);

    expect(sessionLogOutput(sessionId)).toContain(
      ` session/update sessionId=${sessionId} toolCallId=call-1 status=pending`
    );
    close();
  });
});

describe('ACP.availableCommands', () => {
  it('returns the agent commands and the toggleable skills in the session/new response', async () => {
    const { agent, updates, close } = makeHarness(fake => ({
      ...fake,
      skills: [
        makeSkill({ name: 'tdd' }),
        makeSkill({ name: 'always-on', inclusion: SkillInclusion.ALWAYS }),
      ],
    }));
    await initialize(agent);

    const response = await agent.request('session/new', {
      cwd: TEST_CWD,
      mcpServers: [],
    });

    expect(response.availableCommands).toEqual([
      {
        type: 'command',
        name: 'clear',
        description: 'Clears the context window',
      },
      {
        type: 'command',
        name: 'compact',
        description: 'Summarizes the conversation to free context window space',
      },
      {
        type: 'command',
        name: 'effort',
        description: 'Cycles the reasoning effort level',
      },
      {
        type: 'command',
        name: 'model',
        description: 'Selects the model used for inference',
      },
      { type: 'command', name: 'tdd', description: 'Description of tdd' },
    ]);
    // The initial list rides the response; no deferral update is sent.
    expect(
      updates.filter(
        update => update.update.sessionUpdate === 'available_commands_update'
      )
    ).toEqual([]);
    close();
  });

  it('re-sends the command list as an available_commands_update when a skill changes', async () => {
    const { agent, fakes, updates, close } = makeHarness(fake => ({
      ...fake,
      skills: [makeSkill({ name: 'tdd' })],
    }));
    await initialize(agent);
    const sessionId = await newSession(agent);
    updates.length = 0;

    requireFake(fakes).activateSkill('tdd');

    await vi.waitFor(() =>
      expect(
        updates.some(
          update => update.update.sessionUpdate === 'available_commands_update'
        )
      ).toBe(true)
    );
    expect(
      updates.filter(
        update => update.update.sessionUpdate === 'available_commands_update'
      )
    ).toEqual([
      {
        sessionId,
        update: {
          sessionUpdate: 'available_commands_update',
          availableCommands: [
            {
              type: 'command',
              name: 'clear',
              description: 'Clears the context window',
            },
            {
              type: 'command',
              name: 'compact',
              description:
                'Summarizes the conversation to free context window space',
            },
            {
              type: 'command',
              name: 'effort',
              description: 'Cycles the reasoning effort level',
            },
            {
              type: 'command',
              name: 'model',
              description: 'Selects the model used for inference',
            },
            { type: 'command', name: 'tdd', description: 'Description of tdd' },
          ],
        },
      },
    ]);
    close();
  });
});

describe('ACP slash commands', () => {
  it('clears the context on /clear instead of submitting a prompt', async () => {
    const { agent, fakes, updates, close } = makeHarness();
    await initialize(agent);
    const sessionId = await newSession(agent);
    const fake = requireFake(fakes);

    const response = await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: '/clear' }],
    });
    await awaitTurnEnd(updates, sessionId);

    expect(response.messageId).toBeTruthy();
    expect(fake.cleared).toBe(true);
    expect(fake.received).toEqual([]);
    expect(textChunksOf(updates)).toEqual([]);
    close();
  });

  it('reports the context usage reset to zero after /clear', async () => {
    const { agent, updates, close } = makeHarness();
    await initialize(agent);
    const sessionId = await newSession(agent);

    await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: '/clear' }],
    });
    await awaitTurnEnd(updates, sessionId);

    expect(
      updates.find(update => update.update.sessionUpdate === 'usage_update')
        ?.update
    ).toEqual({ sessionUpdate: 'usage_update', used: 0, size: 1_000_000 });
    close();
  });

  it('compacts the context on /compact instead of submitting a prompt', async () => {
    const { agent, fakes, updates, close } = makeHarness();
    await initialize(agent);
    const sessionId = await newSession(agent);
    const fake = requireFake(fakes);

    await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: '/compact' }],
    });
    await awaitTurnEnd(updates, sessionId);

    expect(fake.compacted).toBe(true);
    expect(fake.received).toEqual([]);
    close();
  });

  it('treats an unrecognized slash prompt as an ordinary prompt', async () => {
    const { agent, fakes, updates, close } = makeHarness();
    await initialize(agent);
    const sessionId = await newSession(agent);

    await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: '/definitely-not-a-command' }],
    });
    await awaitTurnEnd(updates, sessionId);

    expect(requireFake(fakes).received).toEqual(['/definitely-not-a-command']);
    close();
  });

  it('activates a skill invoked by name and reports it', async () => {
    const { agent, fakes, updates, close } = makeHarness(fake => ({
      ...fake,
      skills: [makeSkill({ name: 'tdd' })],
    }));
    await initialize(agent);
    const sessionId = await newSession(agent);

    await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: '/tdd' }],
    });
    await awaitTurnEnd(updates, sessionId);

    const fake = requireFake(fakes);
    expect(fake.skills.find(skill => skill.name === 'tdd')?.active).toBe(true);
    expect(noticesOf(updates)).toEqual([
      { sessionUpdate: 'notice', severity: 'info', title: 'Using skill `tdd`' },
    ]);
    close();
  });

  it('deactivates an active skill invoked by name and reports it', async () => {
    const { agent, fakes, updates, close } = makeHarness(fake => ({
      ...fake,
      skills: [makeSkill({ name: 'tdd' })],
    }));
    await initialize(agent);
    const sessionId = await newSession(agent);
    requireFake(fakes).activateSkill('tdd');

    await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: '/tdd' }],
    });
    await awaitTurnEnd(updates, sessionId);

    const fake = requireFake(fakes);
    expect(fake.skills.find(skill => skill.name === 'tdd')?.active).toBe(false);
    expect(noticesOf(updates)).toEqual([
      {
        sessionUpdate: 'notice',
        severity: 'info',
        title: 'Deactivated skill `tdd`',
      },
    ]);
    close();
  });

  it('sets the reasoning effort given as the command input', async () => {
    const { agent, fakes, updates, close } = makeHarness();
    await initialize(agent);
    const sessionId = await newSession(agent);

    await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: '/effort high' }],
    });
    await awaitTurnEnd(updates, sessionId);

    const fake = requireFake(fakes);
    expect(fake.reasoningEffort).toBe(ReasoningEffort.HIGH);
    expect(noticesOf(updates)).toEqual([
      {
        sessionUpdate: 'notice',
        severity: 'info',
        title: 'Reasoning effort set to `high`',
      },
    ]);
    close();
  });

  it('cycles the reasoning effort when no input is given', async () => {
    const { agent, fakes, updates, close } = makeHarness();
    await initialize(agent);
    const sessionId = await newSession(agent);

    await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: '/effort' }],
    });
    await awaitTurnEnd(updates, sessionId);

    const fake = requireFake(fakes);
    expect(fake.reasoningEffort).toBe(ReasoningEffort.HIGH);
    expect(noticesOf(updates)).toEqual([
      {
        sessionUpdate: 'notice',
        severity: 'info',
        title: 'Reasoning effort set to `high`',
      },
    ]);
    close();
  });

  it('reports an unknown reasoning effort input and keeps the current one', async () => {
    const { agent, fakes, updates, close } = makeHarness();
    await initialize(agent);
    const sessionId = await newSession(agent);

    await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: '/effort bogus' }],
    });
    await awaitTurnEnd(updates, sessionId);

    const fake = requireFake(fakes);
    expect(fake.reasoningEffort).toBe(ReasoningEffort.MEDIUM);
    expect(noticesOf(updates)).toEqual([
      {
        sessionUpdate: 'notice',
        severity: 'error',
        title: 'Unknown reasoning effort `bogus`',
      },
    ]);
    close();
  });

  it('sets the model given as the command input', async () => {
    const { agent, fakes, updates, close } = makeHarness();
    await initialize(agent);
    const sessionId = await newSession(agent);

    await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: '/model openai/gpt-6-luna' }],
    });
    await awaitTurnEnd(updates, sessionId);

    const fake = requireFake(fakes);
    expect(fake.model.id).toBe('openai/gpt-6-luna');
    expect(noticesOf(updates)).toEqual([
      {
        sessionUpdate: 'notice',
        severity: 'info',
        title: 'Model set to `GPT-6 Luna Fast`',
      },
    ]);
    close();
  });

  it('reports an unknown model input and keeps the current one', async () => {
    const { agent, fakes, updates, close } = makeHarness();
    await initialize(agent);
    const sessionId = await newSession(agent);

    await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: '/model bogus/model' }],
    });
    await awaitTurnEnd(updates, sessionId);

    const fake = requireFake(fakes);
    expect(fake.model.id).toBe('fake-model');
    expect(noticesOf(updates)).toEqual([
      {
        sessionUpdate: 'notice',
        severity: 'error',
        title: 'Unknown model `bogus/model`',
      },
    ]);
    close();
  });
});

describe('ACP.close', () => {
  it('closes the live connection so the client stops being served', async () => {
    const { acp, agent, close } = makeHarness();
    await initialize(agent);

    acp.close();

    await expect(
      agent.request('session/new', { cwd: TEST_CWD, mcpServers: [] })
    ).rejects.toThrow();
    close();
  });

  it('is a no-op when no connection is live', () => {
    const acp = new AcpV2();

    expect(() => acp.close()).not.toThrow();
  });
});

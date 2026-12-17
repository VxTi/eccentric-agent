import { EventEmitter } from 'node:events';
import {
  client,
  type AnyMessage,
  type ClientApp,
  type ClientContext,
  type ContentBlock,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionNotification,
} from '@agentclientprotocol/sdk';
import {
  ConfigKey,
  type Agent,
  AgentEvents,
  emitEvent,
  EventName,
  getApplicationLogFilePath,
  getSessionLogFilePath,
  ReasoningEffort,
  requestUserInput,
  type SelectedInputOption,
  SkillInclusion,
  type AgentSkill,
  type StatefulAgentSkill,
  ToolSelectionOption,
  type UserInputRequest,
} from '@eccentric-agent/core';
import {
  type FilePath,
  type Message,
  MessageType,
  DeferredTaskStatus,
} from '@eccentric-agent/utils';
import { makeSkill } from '@eccentric-agent/core/__testutils__/agent-fixtures';
import { fakeFs } from '@eccentric-agent/utils/__testutils__/fake-fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import packageManifest from '../package.json';
import { ACP } from './acp';
import {
  teardownApplicationLogFixture,
  useApplicationLogFixture,
} from './__testutils__';

vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const { fakeNodeFsModule } =
    await import('@eccentric-agent/utils/__testutils__/fake-fs');
  return fakeNodeFsModule(actual);
});

const TEST_CWD = '/tmp/acp-test-cwd';

beforeEach(useApplicationLogFixture);
afterEach(teardownApplicationLogFixture);

interface FakeAgentProps {
  signal: AbortSignal;
  cwd: string;
  sessionId?: string;
  /** Deltas emitted as cumulative ASSISTANT messages under one id. */
  script?: string[];
  /** Messages emitted before the scripted deltas, to exercise filtering. */
  noise?: Message[];
  /** Tool-call lifecycle messages emitted after the noise, before the text. */
  tools?: Message[];
  /** Keeps `submitMessage` pending until `interrupt` resolves it. */
  hold?: boolean;
  /** An input request issued after the tool messages, as approvals do. */
  inputRequest?: Omit<
    UserInputRequest<ToolSelectionOption>,
    'channelId' | 'sessionId'
  >;
  /** Skills preloaded by `loadSkills`, as discovery would return them. */
  skills?: AgentSkill[];
}

class FakeAgent extends EventEmitter {
  readonly sessionId: string;
  readonly received: string[] = [];
  readonly receivedFiles: FilePath[][] = [];
  inputAnswer?: SelectedInputOption<ToolSelectionOption>[];
  cleared = false;
  compacted = false;
  private readonly _preloadedSkills: AgentSkill[];
  private readonly _skills: StatefulAgentSkill[] = [];
  private _reasoningEffort: ReasoningEffort = ReasoningEffort.MEDIUM;
  private _model: { id: string; label: string; contextWindow: number } = {
    id: 'fake-model',
    label: 'Fake model',
    contextWindow: 1_000_000,
  };
  private _streaming = false;
  private readonly _script: string[];
  private readonly _noise: Message[];
  private readonly _tools: Message[];
  private _hold: boolean;
  private readonly _inputRequest?: FakeAgentProps['inputRequest'];
  private _release?: () => void;

  constructor({
    signal,
    sessionId,
    script = [],
    noise = [],
    tools = [],
    hold = false,
    inputRequest,
    skills = [],
  }: FakeAgentProps) {
    super();
    this.sessionId = sessionId ?? crypto.randomUUID();
    this._script = script;
    this._noise = noise;
    this._tools = tools;
    this._hold = hold;
    this._inputRequest = inputRequest;
    this._preloadedSkills = skills;
    signal.addEventListener('abort', () => this.interrupt(), { once: true });
  }

  get streaming(): boolean {
    return this._streaming;
  }

  get skills(): StatefulAgentSkill[] {
    return this._skills;
  }

  get reasoningEffort(): ReasoningEffort {
    return this._reasoningEffort;
  }

  get model(): { id: string; label: string; contextWindow: number } {
    return this._model;
  }

  set model(model: { id: string; label: string; contextWindow: number }) {
    this._model = model;
  }

  setConfigValue(key: ConfigKey, value: unknown): void {
    if (key === ConfigKey.REASONING_EFFORT) {
      this._reasoningEffort = value as ReasoningEffort;
    }
  }

  loadSkills(): Promise<boolean> {
    this._preloadedSkills.forEach(skill => this.loadSkill(skill));
    return Promise.resolve(true);
  }

  loadSkill(skill: AgentSkill): void {
    const stateful: StatefulAgentSkill = { ...skill, active: false };
    this._skills.push(stateful);
    this.emit(AgentEvents.SKILL_LOADED, stateful);
  }

  activateSkill(name: string): void {
    const skill = this.requireSkill(name);
    skill.active = true;
    this.emit(AgentEvents.SKILL_ACTIVATED, skill);
  }

  deactivateSkill(name: string): void {
    const skill = this.requireSkill(name);
    skill.active = false;
    this.emit(AgentEvents.SKILL_DEACTIVATED, skill);
  }

  private requireSkill(name: string): StatefulAgentSkill {
    const skill = this._skills.find(candidate => candidate.name === name);
    if (!skill) throw new Error(`Skill \`${name}\` not found`);
    return skill;
  }

  clear(): void {
    this.cleared = true;
  }

  compact(): Promise<void> {
    this.compacted = true;
    return Promise.resolve();
  }

  async submitMessage(
    message: string,
    options?: { referencedFiles?: FilePath[] }
  ): Promise<void> {
    this.received.push(message);
    this.receivedFiles.push(options?.referencedFiles ?? []);
    this._streaming = true;
    this._noise.forEach(noise => this.emit(AgentEvents.MESSAGE, noise));
    // Tool channels emit on the process-wide bus, not the agent instance, so
    // the fakes mirror that split.
    this._tools.forEach(tool =>
      emitEvent(EventName.AGENT_MESSAGE, this.sessionId, tool)
    );
    if (this._inputRequest) {
      this.inputAnswer = await requestUserInput({
        ...this._inputRequest,
        session: this,
        cancellable: true,
      });
    }
    let content = '';
    const id = crypto.randomUUID();
    for (const delta of this._script) {
      content += delta;
      this.emit(AgentEvents.MESSAGE, {
        type: MessageType.ASSISTANT,
        id,
        content,
      });
    }
    if (this._hold) {
      // Hold is one-shot: a later prompt on the same fake must complete.
      this._hold = false;
      await new Promise<void>(resolve => {
        this._release = resolve;
      });
    }
    this._streaming = false;
  }

  interrupt(): void {
    this.emit(AgentEvents.TURN_INTERRUPTED);
    this._release?.();
  }

  cancelStreaming(): void {
    this.interrupt();
  }
}

interface Harness {
  acp: ACP;
  agent: ClientContext;
  updates: SessionNotification[];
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
  acp: ACP,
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
  const acp = new ACP({
    agentFactory: factoryProps => {
      const fake = new FakeAgent(configureFake(factoryProps));
      fakes.push(fake);
      props.push({ cwd: factoryProps.cwd, signal: factoryProps.signal });
      return fake as unknown as Agent;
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
    protocolVersion: 1,
    clientInfo: { name: 'test-client', version: '1.0.0' },
  });
}

async function newSession(agent: ClientContext): Promise<string> {
  const response = await agent.request('session/new', {
    cwd: TEST_CWD,
    mcpServers: [],
  });
  return response.sessionId;
}

function textChunksOf(updates: SessionNotification[]): string[] {
  return updates.flatMap(update => {
    if (update.update.sessionUpdate !== 'agent_message_chunk') return [];

    const content = update.update.content;
    return content.type === 'text' ? [content.text] : [];
  });
}

function toolUpdatesOf(updates: SessionNotification[]) {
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
      protocolVersion: 1,
      clientInfo: { name: 'test-client', version: '1.0.0' },
    });

    expect(response.protocolVersion).toBe(1);
    expect(response.agentInfo?.name).toBe('eccentric-agent');
    expect(response.agentInfo?.title).toBe('Eccentric Agent');
    expect(response.agentCapabilities?.promptCapabilities).toEqual({});
    expect(response.authMethods).toEqual([]);
    close();
  });

  it('reports the acp package version as the agent version', async () => {
    const { agent, close } = makeHarness();

    const response = await agent.request('initialize', {
      protocolVersion: 1,
      clientInfo: { name: 'test-client', version: '1.0.0' },
    });

    expect(response.agentInfo?.version).toBe(packageManifest.version);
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

describe('ACP.session/prompt', () => {
  it('returns end_turn and streams assistant output as diffs, not cumulative content', async () => {
    const { agent, updates, close } = makeHarness();
    await initialize(agent);
    const sessionId = await newSession(agent);

    const response = await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'hi' }],
    });

    expect(response.stopReason).toBe('end_turn');
    expect(textChunksOf(updates)).toEqual(['Hello', ', ', 'world']);
    expect(textChunksOf(updates).join('')).toBe('Hello, world');
    close();
  });

  it('joins the text blocks of a prompt into the submitted message', async () => {
    const { agent, fakes, close } = makeHarness();
    await initialize(agent);
    const sessionId = await newSession(agent);

    await agent.request('session/prompt', {
      sessionId,
      prompt: [
        { type: 'text', text: 'first part' },
        { type: 'text', text: 'second part' },
      ],
    });

    expect(requireFake(fakes).received).toEqual(['first part\nsecond part']);
    close();
  });

  it('includes resource_link blocks as link lines in the submitted message', async () => {
    const { agent, fakes, close } = makeHarness();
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

    expect(requireFake(fakes).received).toEqual([
      'look at this\n- [Notes](file:///tmp/notes.md)',
    ]);
    close();
  });

  it('falls back to the name when a resource_link carries no title', async () => {
    const { agent, fakes, close } = makeHarness();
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
    const { agent, fakes, close } = makeHarness();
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

    expect(response.stopReason).toBe('end_turn');
    expect(requireFake(fakes).received).toEqual(['after the rejection']);
    close();
  });

  it('passes local file resource_link uris to core as referenced files', async () => {
    const { agent, fakes, close } = makeHarness();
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

    const fake = requireFake(fakes);
    expect(fake.received).toEqual([
      'look at this\n- [Notes](file:///tmp/notes.md)',
    ]);
    expect(fake.receivedFiles).toEqual([['/tmp/notes.md']]);
    close();
  });

  it('keeps a non-file resource_link as a markdown link only', async () => {
    const { agent, fakes, close } = makeHarness();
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

    const messageIds = new Set(
      updates
        .map(update => update.update)
        .filter(update => update.sessionUpdate === 'agent_message_chunk')
        .map(update => update.messageId)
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

      expect(textChunksOf(updates)).toEqual(['answer']);
      close();
    }
  );

  it('forwards tool-call messages as tool_call and tool_call_update notifications', async () => {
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

    expect(response.stopReason).toBe('end_turn');
    expect(toolUpdatesOf(updates)).toEqual([
      {
        sessionUpdate: 'tool_call',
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

    expect(toolUpdatesOf(updates)[0]).toMatchObject({
      sessionUpdate: 'tool_call',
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
    const { agent, fakes, permissionRequests, close } = makeHarness(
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

    expect(permissionRequests).toEqual([
      {
        sessionId,
        toolCall: { toolCallId: 'call-1' },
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
    const { agent, fakes, close } = makeHarness(fake => ({
      ...fake,
      inputRequest: approvalRequest('call-1'),
    }));
    await initialize(agent);
    const sessionId = await newSession(agent);

    await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'hi' }],
    });

    expect(requireFake(fakes).inputAnswer).toEqual([{ cancelled: true }]);
    close();
  });

  it('cancels an input request that gates no tool call without asking the client', async () => {
    const { agent, fakes, permissionRequests, close } = makeHarness(fake => ({
      ...fake,
      inputRequest: { ...approvalRequest('call-1'), toolCallId: undefined },
    }));
    await initialize(agent);
    const sessionId = await newSession(agent);

    await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'hi' }],
    });

    expect(permissionRequests).toEqual([]);
    expect(requireFake(fakes).inputAnswer).toEqual([{ cancelled: true }]);
    close();
  });

  it('forwards a generic notice only once even when re-emitted', async () => {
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

    expect(textChunksOf(updates)).toEqual(['mind the gap']);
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

  it('reports cancelled when the turn is interrupted mid-turn', async () => {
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

    expect(response.stopReason).toBe('cancelled');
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

    expect((await first).stopReason).toBe('cancelled');
    expect(lifetimeSignal.aborted).toBe(false);

    const second = await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'second' }],
    });

    expect(second.stopReason).toBe('end_turn');
    expect(fake.received).toEqual(['first', 'second']);
    close();
  });

  it('cancels a prompt queued behind a held turn when the session is cancelled', async () => {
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

    expect((await first).stopReason).toBe('cancelled');
    expect((await second).stopReason).toBe('cancelled');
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
        protocolVersion: 1,
        clientInfo: { name: 'second-client', version: '1.0.0' },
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
    const { agent, close } = makeHarness();
    await initialize(agent);
    const sessionId = await newSession(agent);

    const response = await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'hi' }],
    });

    expect(response.stopReason).toBe('end_turn');
    const output = sessionLogOutput(sessionId);
    expect(output).toContain(` session/prompt sessionId=${sessionId} blocks=1`);
    expect(output).toContain(
      ` session/prompt sessionId=${sessionId} stopReason=end_turn`
    );
    close();
  });

  it('logs forwarded tool calls with the tool call id and status to the session log', async () => {
    const { agent, close } = makeHarness(fake => ({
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

    expect(sessionLogOutput(sessionId)).toContain(
      ` session/update sessionId=${sessionId} toolCallId=call-1 status=pending`
    );
    close();
  });
});

describe('ACP.available_commands_update', () => {
  it('sends the agent commands and the toggleable skills once after session/new', async () => {
    const { agent, updates, close } = makeHarness(fake => ({
      ...fake,
      skills: [
        makeSkill({ name: 'tdd' }),
        makeSkill({ name: 'always-on', inclusion: SkillInclusion.ALWAYS }),
      ],
    }));
    await initialize(agent);
    const sessionId = await newSession(agent);

    // The first command list is deferred past the session/new response.
    await vi.waitFor(() =>
      expect(
        updates.some(
          update => update.update.sessionUpdate === 'available_commands_update'
        )
      ).toBe(true)
    );
    const commandUpdates = updates.filter(
      update => update.update.sessionUpdate === 'available_commands_update'
    );
    expect(commandUpdates).toEqual([
      {
        sessionId,
        update: {
          sessionUpdate: 'available_commands_update',
          availableCommands: [
            { name: 'clear', description: 'Clears the context window' },
            {
              name: 'compact',
              description:
                'Summarizes the conversation to free context window space',
            },
            {
              name: 'effort',
              description: 'Cycles the reasoning effort level',
            },
            {
              name: 'model',
              description: 'Selects the model used for inference',
            },
            { name: 'tdd', description: 'Description of tdd' },
          ],
        },
      },
    ]);
    close();
  });

  it('re-sends the command list when a skill changes', async () => {
    const { agent, fakes, updates, close } = makeHarness(fake => ({
      ...fake,
      skills: [makeSkill({ name: 'tdd' })],
    }));
    await initialize(agent);
    await newSession(agent);
    updates.length = 0;

    requireFake(fakes).activateSkill('tdd');

    await vi.waitFor(() =>
      expect(
        updates.some(
          update => update.update.sessionUpdate === 'available_commands_update'
        )
      ).toBe(true)
    );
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

    expect(response.stopReason).toBe('end_turn');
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

    expect(
      updates.find(update => update.update.sessionUpdate === 'usage_update')
        ?.update
    ).toEqual({ sessionUpdate: 'usage_update', used: 0, size: 1_000_000 });
    close();
  });

  it('compacts the context on /compact instead of submitting a prompt', async () => {
    const { agent, fakes, close } = makeHarness();
    await initialize(agent);
    const sessionId = await newSession(agent);
    const fake = requireFake(fakes);

    await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: '/compact' }],
    });

    expect(fake.compacted).toBe(true);
    expect(fake.received).toEqual([]);
    close();
  });

  it('treats an unrecognized slash prompt as an ordinary prompt', async () => {
    const { agent, fakes, close } = makeHarness();
    await initialize(agent);
    const sessionId = await newSession(agent);

    await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: '/definitely-not-a-command' }],
    });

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

    const fake = requireFake(fakes);
    expect(fake.skills.find(skill => skill.name === 'tdd')?.active).toBe(true);
    expect(textChunksOf(updates)).toEqual(['Using skill `tdd`']);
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

    const fake = requireFake(fakes);
    expect(fake.skills.find(skill => skill.name === 'tdd')?.active).toBe(false);
    expect(textChunksOf(updates)).toEqual(['Deactivated skill `tdd`']);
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

    const fake = requireFake(fakes);
    expect(fake.reasoningEffort).toBe(ReasoningEffort.HIGH);
    expect(textChunksOf(updates)).toEqual(['Reasoning effort set to `high`']);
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

    const fake = requireFake(fakes);
    expect(fake.reasoningEffort).toBe(ReasoningEffort.HIGH);
    expect(textChunksOf(updates)).toEqual(['Reasoning effort set to `high`']);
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

    const fake = requireFake(fakes);
    expect(fake.reasoningEffort).toBe(ReasoningEffort.MEDIUM);
    expect(textChunksOf(updates)).toEqual(['Unknown reasoning effort `bogus`']);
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

    const fake = requireFake(fakes);
    expect(fake.model.id).toBe('openai/gpt-6-luna');
    expect(textChunksOf(updates)).toEqual(['Model set to `GPT-6 Luna Fast`']);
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

    const fake = requireFake(fakes);
    expect(fake.model.id).toBe('fake-model');
    expect(textChunksOf(updates)).toEqual(['Unknown model `bogus/model`']);
    close();
  });
});

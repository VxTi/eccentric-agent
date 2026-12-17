import { EventEmitter } from 'node:events';
import {
  client,
  type AnyMessage,
  type ClientApp,
  type ClientCapabilities,
  type ClientContext,
  type CreateElicitationRequest,
  type CreateElicitationResponse,
  type ElicitationSchema,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
} from '@agentclientprotocol/sdk';
import {
  AgentEvents,
  FREE_TEXT_INPUT_ID,
  type Agent,
  requestUserInput,
  type SelectedInputOption,
  ToolSelectionOption,
  type UserInputRequest,
} from '@eccentric-agent/core';
import { MessageType } from '@eccentric-agent/utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

const TEST_CWD = '/tmp/acp-input-requests-test-cwd';

beforeEach(useApplicationLogFixture);
afterEach(teardownApplicationLogFixture);

const ELICITATION_FORM: ClientCapabilities = { elicitation: { form: {} } };
const ELICITATION_URL_ONLY: ClientCapabilities = { elicitation: { url: {} } };

interface FakeAgentProps {
  signal: AbortSignal;
  cwd: string;
  sessionId?: string;
  /** Deltas emitted as cumulative ASSISTANT messages under one id. */
  script?: string[];
  /** An input request issued during the turn, as core's dialogs do. */
  inputRequest?: Omit<UserInputRequest, 'channelId' | 'sessionId'>;
}

class FakeAgent extends EventEmitter {
  readonly sessionId: string;
  readonly received: string[] = [];
  inputAnswer?: SelectedInputOption[];
  private readonly _script: string[];
  private readonly _inputRequest?: FakeAgentProps['inputRequest'];

  constructor({
    signal,
    sessionId,
    script = [],
    inputRequest,
  }: FakeAgentProps) {
    super();
    this.sessionId = sessionId ?? crypto.randomUUID();
    this._script = script;
    this._inputRequest = inputRequest;
    signal.addEventListener('abort', () => this.interrupt(), { once: true });
  }

  async submitMessage(message: string): Promise<void> {
    this.received.push(message);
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
    if (this._inputRequest) {
      this.inputAnswer = await requestUserInput({
        ...this._inputRequest,
        session: this,
        cancellable: true,
      });
    }
  }

  interrupt(): void {
    this.emit(AgentEvents.TURN_INTERRUPTED);
  }

  cancelStreaming(): void {
    this.interrupt();
  }

  loadSkills(): Promise<boolean> {
    return Promise.resolve(true);
  }
}
interface Harness {
  agent: ClientContext;
  fakes: FakeAgent[];
  elicitationRequests: CreateElicitationRequest[];
  permissionRequests: RequestPermissionRequest[];
  close: () => void;
}

// Manually pumped pipe instead of two TransformStreams: a TransformStream
// side stays open when the peer connection closes.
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
        // The agent may already have torn this pipe down.
      }
    },
  };
}

const CANCELLED_PERMISSION: RequestPermissionResponse = {
  outcome: { outcome: 'cancelled' },
};

function makeHarness(
  configureFake: (props: FakeAgentProps) => FakeAgentProps = fake => fake,
  answerElicitation: (
    request: CreateElicitationRequest
  ) => CreateElicitationResponse = () => ({ action: 'accept' })
): Harness {
  const fakes: FakeAgent[] = [];
  const acp = new ACP({
    agentFactory: factoryProps => {
      const fake = new FakeAgent(configureFake(factoryProps));
      fakes.push(fake);
      return fake as unknown as Agent;
    },
  });

  const clientApp = client({ name: 'test-client' });
  const elicitationRequests: CreateElicitationRequest[] = [];
  clientApp.onRequest('elicitation/create', ctx => {
    elicitationRequests.push(ctx.params);
    return answerElicitation(ctx.params);
  });
  const permissionRequests: RequestPermissionRequest[] = [];
  clientApp.onRequest('session/request_permission', ctx => {
    permissionRequests.push(ctx.params);
    return CANCELLED_PERMISSION;
  });

  const pipe = connectOverPipe(acp, clientApp);
  return {
    agent: pipe.agent,
    fakes,
    elicitationRequests,
    permissionRequests,
    close: pipe.close,
  };
}

async function initialize(
  agent: ClientContext,
  clientCapabilities?: ClientCapabilities
): Promise<void> {
  await agent.request('initialize', {
    protocolVersion: 1,
    clientInfo: { name: 'test-client', version: '1.0.0' },
    ...(clientCapabilities ? { clientCapabilities } : {}),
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

function optionsRequest(
  overrides: Partial<FakeAgentProps['inputRequest']> = {}
): NonNullable<FakeAgentProps['inputRequest']> {
  return {
    title: 'Choose',
    description: 'Pick a door',
    options: [
      { label: 'Door A', value: 'a' },
      { label: 'Door B', value: 'b' },
    ],
    ...overrides,
  };
}

function requireFake(fakes: FakeAgent[]): FakeAgent {
  const fake = fakes[0];
  if (!fake) throw new Error('fake agent was not created');
  return fake;
}

/** The agent only sends form elicitations; the union type just does not know. */
function schemaOf(request: CreateElicitationRequest): ElicitationSchema {
  return (request as Extract<CreateElicitationRequest, { mode: 'form' }>)
    .requestedSchema;
}

describe('ACP elicitation input requests', () => {
  it('maps a non-tool single-choice request to a form elicitation and resolves the choice', async () => {
    const { agent, fakes, elicitationRequests, close } = makeHarness(
      fake => ({ ...fake, inputRequest: optionsRequest() }),
      () => ({ action: 'accept', content: { choice: 'b' } })
    );
    await initialize(agent, ELICITATION_FORM);
    const sessionId = await newSession(agent);

    await prompt(agent, sessionId);

    expect(elicitationRequests).toEqual([
      {
        mode: 'form',
        sessionId,
        message: 'Pick a door',
        requestedSchema: {
          type: 'object',
          title: 'Choose',
          required: ['choice'],
          properties: {
            choice: {
              type: 'string',
              oneOf: [
                { const: 'a', title: 'Door A' },
                { const: 'b', title: 'Door B' },
              ],
            },
          },
        },
      },
    ]);
    expect(requireFake(fakes).inputAnswer).toEqual([
      { label: 'Door B', value: 'b' },
    ]);
    close();
  });

  it('maps allowMultiple to a multi-select property and resolves the selected options', async () => {
    const { agent, fakes, elicitationRequests, close } = makeHarness(
      fake => ({
        ...fake,
        inputRequest: optionsRequest({
          options: [
            { label: 'Door A', value: 'a' },
            { label: 'Door B', value: 'b' },
            { label: 'Door C', value: 'c' },
          ],
          allowMultiple: true,
        }),
      }),
      () => ({ action: 'accept', content: { choices: ['c', 'a'] } })
    );
    await initialize(agent, ELICITATION_FORM);
    const sessionId = await newSession(agent);

    await prompt(agent, sessionId);

    expect(schemaOf(elicitationRequests[0]!)).toEqual({
      type: 'object',
      title: 'Choose',
      properties: {
        choices: {
          type: 'array',
          minItems: 1,
          items: {
            anyOf: [
              { const: 'a', title: 'Door A' },
              { const: 'b', title: 'Door B' },
              { const: 'c', title: 'Door C' },
            ],
          },
        },
      },
    });
    expect(requireFake(fakes).inputAnswer).toEqual([
      { label: 'Door A', value: 'a' },
      { label: 'Door C', value: 'c' },
    ]);
    close();
  });

  it('maps allowTextInput to a free-text property and resolves the typed text', async () => {
    const { agent, fakes, elicitationRequests, close } = makeHarness(
      fake => ({
        ...fake,
        inputRequest: optionsRequest({ allowTextInput: true }),
      }),
      () => ({ action: 'accept', content: { text: 'the purple door' } })
    );
    await initialize(agent, ELICITATION_FORM);
    const sessionId = await newSession(agent);

    await prompt(agent, sessionId);

    expect(schemaOf(elicitationRequests[0]!)).toEqual({
      type: 'object',
      title: 'Choose',
      properties: {
        choice: {
          type: 'string',
          oneOf: [
            { const: 'a', title: 'Door A' },
            { const: 'b', title: 'Door B' },
          ],
        },
        text: { type: 'string' },
      },
    });
    expect(requireFake(fakes).inputAnswer).toEqual([
      { value: FREE_TEXT_INPUT_ID, label: 'the purple door' },
    ]);
    close();
  });

  it('answers a declined or cancelled elicitation as a cancelled input', async () => {
    for (const action of ['decline', 'cancel'] as const) {
      const { agent, fakes, close } = makeHarness(
        fake => ({ ...fake, inputRequest: optionsRequest() }),
        () => ({ action })
      );
      await initialize(agent, ELICITATION_FORM);
      const sessionId = await newSession(agent);

      await prompt(agent, sessionId);

      expect(requireFake(fakes).inputAnswer).toEqual([{ cancelled: true }]);
      close();
    }
  });

  it('answers an acceptance without a usable reply as a cancelled input', async () => {
    const { agent, fakes, close } = makeHarness(
      fake => ({ ...fake, inputRequest: optionsRequest() }),
      () => ({ action: 'accept', content: { choice: 'nonexistent' } })
    );
    await initialize(agent, ELICITATION_FORM);
    const sessionId = await newSession(agent);

    await prompt(agent, sessionId);

    expect(requireFake(fakes).inputAnswer).toEqual([{ cancelled: true }]);
    close();
  });

  it('cancels a non-tool input request when the client lacks form elicitation', async () => {
    for (const clientCapabilities of [undefined, ELICITATION_URL_ONLY]) {
      const { agent, fakes, elicitationRequests, permissionRequests, close } =
        makeHarness(fake => ({ ...fake, inputRequest: optionsRequest() }));
      await initialize(agent, clientCapabilities);
      const sessionId = await newSession(agent);

      await prompt(agent, sessionId);

      expect(elicitationRequests).toEqual([]);
      expect(permissionRequests).toEqual([]);
      expect(requireFake(fakes).inputAnswer).toEqual([{ cancelled: true }]);
      close();
    }
  });

  it('keeps tool approvals on session/request_permission, not elicitation', async () => {
    const { agent, fakes, elicitationRequests, permissionRequests, close } =
      makeHarness(
        fake => ({
          ...fake,
          inputRequest: {
            title: 'Approval required',
            toolCallId: 'call-1',
            options: [
              { label: 'Approve', value: ToolSelectionOption.ALLOW },
              { label: 'Deny', value: ToolSelectionOption.DENY },
            ],
          },
        }),
        () => ({ action: 'accept', content: { choice: 'allow' } })
      );
    await initialize(agent, ELICITATION_FORM);
    const sessionId = await newSession(agent);

    await prompt(agent, sessionId);

    expect(elicitationRequests).toEqual([]);
    expect(permissionRequests).toEqual([
      {
        sessionId,
        toolCall: { toolCallId: 'call-1' },
        options: [
          { optionId: 'allow', name: 'Approve', kind: 'allow_once' },
          { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
        ],
      },
    ]);
    expect(requireFake(fakes).inputAnswer).toEqual([{ cancelled: true }]);
    close();
  });

  it('answers a failed elicitation request as a cancelled input', async () => {
    const { agent, fakes, close } = makeHarness(
      fake => ({ ...fake, inputRequest: optionsRequest() }),
      () => {
        throw new Error('client exploded');
      }
    );
    await initialize(agent, ELICITATION_FORM);
    const sessionId = await newSession(agent);

    await prompt(agent, sessionId);

    expect(requireFake(fakes).inputAnswer).toEqual([{ cancelled: true }]);
    close();
  });
});

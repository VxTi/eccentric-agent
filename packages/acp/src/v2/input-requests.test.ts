import {
  client,
  type AnyMessage,
  type CancelRequestNotification,
  type ClientApp,
  type ClientCapabilities,
  type ClientContext,
  type CreateElicitationRequest,
  type CreateElicitationResponse,
  type ElicitationSchema,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type UpdateSessionNotification,
} from '@agentclientprotocol/sdk/experimental/v2';
import {
  FREE_TEXT_INPUT_ID,
  type Agent,
  ToolSelectionOption,
} from '@eccentric-agent/core';
import {
  FakeAgent,
  type FakeAgentProps,
} from '@eccentric-agent/core/__testutils__/fake-agent';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

const TEST_CWD = '/tmp/acp-input-requests-test-cwd';

beforeEach(useApplicationLogFixture);
afterEach(teardownApplicationLogFixture);

const ELICITATION_FORM: ClientCapabilities = { elicitation: { form: {} } };
const ELICITATION_URL_ONLY: ClientCapabilities = { elicitation: { url: {} } };

interface Harness {
  agent: ClientContext;
  fakes: FakeAgent[];
  updates: UpdateSessionNotification[];
  elicitationRequests: CreateElicitationRequest[];
  permissionRequests: RequestPermissionRequest[];
  /** Raw agent→client messages, in wire order. */
  wire: AnyMessage[];
  /** How many held requests the client dismissed because their request
   *  signal aborted — the `$/cancel_request` side effect. */
  dismissals: { permissions: number; elicitations: number };
  close: () => void;
}

/** The `$/cancel_request` notifications on the wire, in order. */
function cancelRequestsOf(wire: AnyMessage[]): CancelRequestNotification[] {
  return wire
    .filter(
      (message): message is AnyMessage & { method: string; params: unknown } =>
        'method' in message && message.method === '$/cancel_request'
    )
    .map(message => message.params as CancelRequestNotification);
}

// Manually pumped pipe instead of two TransformStreams: a TransformStream
// side stays open when the peer connection closes.
function connectOverPipe(
  acp: AcpV2,
  clientApp: ClientApp,
  onAgentMessage?: (message: AnyMessage) => void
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
    write: chunk => {
      onAgentMessage?.(chunk);
      return clientInputWriter.write(chunk);
    },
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

const CANCELLED_ELICITATION: CreateElicitationResponse = { action: 'cancel' };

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

function makeHarness(
  configureFake: (props: FakeAgentProps) => FakeAgentProps = fake => fake,
  answerElicitation: (
    request: CreateElicitationRequest
  ) => CreateElicitationResponse = () => ({ action: 'accept' }),
  holdPendingRequests = false
): Harness {
  const fakes: FakeAgent[] = [];
  const acp = new AcpV2({
    agentFactory: factoryProps => {
      const fake = new FakeAgent(configureFake(factoryProps));
      fakes.push(fake);
      return fake as unknown as Agent;
    },
  });

  const clientApp = client({ name: 'test-client' });
  const updates: UpdateSessionNotification[] = [];
  clientApp.onNotification('session/update', ctx => {
    updates.push(ctx.params);
  });
  // Every raw agent→client message, so the tests can observe notifications the
  // SDK client consumes internally (such as `$/cancel_request`).
  const wire: AnyMessage[] = [];
  const elicitationRequests: CreateElicitationRequest[] = [];
  const permissionRequests: RequestPermissionRequest[] = [];
  const dismissals = { permissions: 0, elicitations: 0 };
  clientApp.onRequest('elicitation/create', ctx => {
    elicitationRequests.push(ctx.params);
    if (holdPendingRequests) {
      return holdUntilCancelled(ctx.signal).then(() => {
        dismissals.elicitations++;
        return CANCELLED_ELICITATION;
      });
    }
    return answerElicitation(ctx.params);
  });
  clientApp.onRequest('session/request_permission', ctx => {
    permissionRequests.push(ctx.params);
    if (holdPendingRequests) {
      return holdUntilCancelled(ctx.signal).then(() => {
        dismissals.permissions++;
        return CANCELLED_PERMISSION;
      });
    }
    return CANCELLED_PERMISSION;
  });

  const pipe = connectOverPipe(acp, clientApp, message => wire.push(message));
  return {
    agent: pipe.agent,
    fakes,
    updates,
    elicitationRequests,
    permissionRequests,
    wire,
    dismissals,
    close: pipe.close,
  };
}

async function initialize(
  agent: ClientContext,
  clientCapabilities?: ClientCapabilities
): Promise<void> {
  await agent.request('initialize', {
    protocolVersion: 2,
    info: { name: 'test-client', version: '1.0.0' },
    ...(clientCapabilities ? { capabilities: clientCapabilities } : {}),
  });
}

async function newSession(agent: ClientContext): Promise<string> {
  const response = await agent.request('session/new', {
    cwd: TEST_CWD,
    mcpServers: [],
  });
  return response.sessionId;
}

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

async function prompt(
  agent: ClientContext,
  updates: UpdateSessionNotification[],
  sessionId: string
): Promise<void> {
  await agent.request('session/prompt', {
    sessionId,
    prompt: [{ type: 'text', text: 'hi' }],
  });
  await awaitTurnEnd(updates, sessionId);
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
    const { agent, fakes, updates, elicitationRequests, close } = makeHarness(
      fake => ({ ...fake, inputRequest: optionsRequest() }),
      () => ({ action: 'accept', content: { choice: 'b' } })
    );
    await initialize(agent, ELICITATION_FORM);
    const sessionId = await newSession(agent);

    await prompt(agent, updates, sessionId);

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
    const { agent, fakes, updates, elicitationRequests, close } = makeHarness(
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

    await prompt(agent, updates, sessionId);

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
    const { agent, fakes, updates, elicitationRequests, close } = makeHarness(
      fake => ({
        ...fake,
        inputRequest: optionsRequest({ allowTextInput: true }),
      }),
      () => ({ action: 'accept', content: { text: 'the purple door' } })
    );
    await initialize(agent, ELICITATION_FORM);
    const sessionId = await newSession(agent);

    await prompt(agent, updates, sessionId);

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

  it.each`
    action
    ${'decline'}
    ${'cancel'}
  `(
    'answers a $action elicitation as a cancelled input',
    async ({ action }) => {
      const { agent, fakes, updates, close } = makeHarness(
        fake => ({ ...fake, inputRequest: optionsRequest() }),
        () => ({ action })
      );
      await initialize(agent, ELICITATION_FORM);
      const sessionId = await newSession(agent);

      await prompt(agent, updates, sessionId);

      expect(requireFake(fakes).inputAnswer).toEqual([{ cancelled: true }]);
      close();
    }
  );

  it('answers an acceptance without a usable reply as a cancelled input', async () => {
    const { agent, fakes, updates, close } = makeHarness(
      fake => ({ ...fake, inputRequest: optionsRequest() }),
      () => ({ action: 'accept', content: { choice: 'nonexistent' } })
    );
    await initialize(agent, ELICITATION_FORM);
    const sessionId = await newSession(agent);

    await prompt(agent, updates, sessionId);

    expect(requireFake(fakes).inputAnswer).toEqual([{ cancelled: true }]);
    close();
  });

  it.each`
    label         | clientCapabilities
    ${'no caps'}  | ${undefined}
    ${'url only'} | ${ELICITATION_URL_ONLY}
  `(
    'cancels a non-tool input request for a $label client',
    async ({ clientCapabilities }) => {
      const {
        agent,
        fakes,
        updates,
        elicitationRequests,
        permissionRequests,
        close,
      } = makeHarness(fake => ({ ...fake, inputRequest: optionsRequest() }));
      await initialize(agent, clientCapabilities);
      const sessionId = await newSession(agent);

      await prompt(agent, updates, sessionId);

      expect(elicitationRequests).toEqual([]);
      expect(permissionRequests).toEqual([]);
      expect(requireFake(fakes).inputAnswer).toEqual([{ cancelled: true }]);
      close();
    }
  );

  it('keeps tool approvals on session/request_permission, not elicitation', async () => {
    const {
      agent,
      fakes,
      updates,
      elicitationRequests,
      permissionRequests,
      close,
    } = makeHarness(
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

    await prompt(agent, updates, sessionId);

    expect(elicitationRequests).toEqual([]);
    expect(permissionRequests).toEqual([
      {
        sessionId,
        title: 'Approval required',
        subject: { type: 'tool_call', toolCall: { toolCallId: 'call-1' } },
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
    const { agent, fakes, updates, close } = makeHarness(
      fake => ({ ...fake, inputRequest: optionsRequest() }),
      () => {
        throw new Error('client exploded');
      }
    );
    await initialize(agent, ELICITATION_FORM);
    const sessionId = await newSession(agent);

    await prompt(agent, updates, sessionId);

    expect(requireFake(fakes).inputAnswer).toEqual([{ cancelled: true }]);
    close();
  });

  it('cancels a pending permission request with $/cancel_request when the turn is cancelled', async () => {
    const {
      agent,
      fakes,
      updates,
      permissionRequests,
      wire,
      dismissals,
      close,
    } = makeHarness(
      fake => ({
        ...fake,
        inputRequestAtStart: {
          title: 'Approval required',
          toolCallId: 'call-1',
          options: [
            { label: 'Approve', value: ToolSelectionOption.ALLOW },
            { label: 'Deny', value: ToolSelectionOption.DENY },
          ],
        },
      }),
      () => ({ action: 'accept' }),
      true
    );
    await initialize(agent, ELICITATION_FORM);
    const sessionId = await newSession(agent);

    const turn = agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'hi' }],
    });
    await vi.waitFor(() => expect(permissionRequests).toHaveLength(1));
    await agent.notify('session/cancel', { sessionId });

    await expect(turn).resolves.toMatchObject({
      messageId: expect.any(String),
    });
    await awaitTurnEnd(updates, sessionId);

    expect(cancelRequestsOf(wire)).toEqual([{ requestId: expect.any(Number) }]);
    // The client dismissed the held request because its own request signal
    // aborted — the `$/cancel_request` side effect.
    await vi.waitFor(() => expect(dismissals.permissions).toBe(1));
    expect(requireFake(fakes).inputAnswer).toBeUndefined();
    expect(stateUpdatesOf(updates, sessionId).at(-1)).toEqual({
      sessionUpdate: 'state_update',
      state: 'idle',
      stopReason: 'cancelled',
    });
    close();
  });

  it('cancels a pending elicitation with $/cancel_request when the turn is cancelled', async () => {
    const {
      agent,
      fakes,
      updates,
      elicitationRequests,
      wire,
      dismissals,
      close,
    } = makeHarness(
      fake => ({ ...fake, inputRequestAtStart: optionsRequest() }),
      () => ({ action: 'accept' }),
      true
    );
    await initialize(agent, ELICITATION_FORM);
    const sessionId = await newSession(agent);

    const turn = agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'hi' }],
    });
    await vi.waitFor(() => expect(elicitationRequests).toHaveLength(1));
    await agent.notify('session/cancel', { sessionId });

    await expect(turn).resolves.toMatchObject({
      messageId: expect.any(String),
    });
    await awaitTurnEnd(updates, sessionId);

    expect(cancelRequestsOf(wire)).toEqual([{ requestId: expect.any(Number) }]);
    await vi.waitFor(() => expect(dismissals.elicitations).toBe(1));
    expect(requireFake(fakes).inputAnswer).toBeUndefined();
    expect(stateUpdatesOf(updates, sessionId).at(-1)).toEqual({
      sessionUpdate: 'state_update',
      state: 'idle',
      stopReason: 'cancelled',
    });
    close();
  });
});

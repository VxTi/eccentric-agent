import { EventEmitter } from 'node:events';
import {
  client,
  type AnyMessage,
  type ClientApp,
  type ClientContext,
  type UpdateSessionNotification,
} from '@agentclientprotocol/sdk/experimental/v2';
import {
  ConfigKey,
  DEFAULT_MODEL,
  getModelCatalog,
  ReasoningEffort,
  type Agent,
  AgentEvents,
} from '@eccentric-agent/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AcpV2 } from './acp';
import {
  teardownApplicationLogFixture,
  useApplicationLogFixture,
} from '../__testutils__';

const { streamTextMock } = vi.hoisted(() => ({ streamTextMock: vi.fn() }));

vi.mock('ai', async importOriginal => {
  const actual = await importOriginal<typeof import('ai')>();
  return { ...actual, streamText: streamTextMock };
});

vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const { fakeNodeFsModule } =
    await import('@eccentric-agent/utils/__testutils__/fake-fs');
  return fakeNodeFsModule(actual);
});

const TEST_CWD = '/tmp/acp-test-cwd';

beforeEach(useApplicationLogFixture);
afterEach(teardownApplicationLogFixture);

/** Minimal AgentBase surface over an EventEmitter: getters the config-option
 *  mapping reads, `setConfigValue`/`model` the writes go through. */
class FakeAgent extends EventEmitter {
  readonly sessionId: string;
  private readonly _config = new Map<ConfigKey, unknown>();

  /** `session/new` reads the advertised command list, built from skills. */
  get skills(): [] {
    return [];
  }

  constructor({
    signal,
    sessionId,
  }: {
    signal: AbortSignal;
    sessionId?: string;
  }) {
    super();
    this.sessionId = sessionId ?? crypto.randomUUID();
    signal.addEventListener('abort', () => {}, { once: true });
  }

  get model(): ReturnType<typeof getModelCatalog>[number] {
    return this.getConfigValue(ConfigKey.MODEL, DEFAULT_MODEL) as ReturnType<
      typeof getModelCatalog
    >[number];
  }

  set model(model: ReturnType<typeof getModelCatalog>[number]) {
    this._config.set(ConfigKey.MODEL, model);
    this.emit(AgentEvents.MODEL_CHANGE, model);
  }

  get reasoningEffort(): ReasoningEffort {
    return this.getConfigValue(
      ConfigKey.REASONING_EFFORT,
      ReasoningEffort.MEDIUM
    ) as ReasoningEffort;
  }

  get autoApprove(): boolean {
    return this.getConfigValue(ConfigKey.AUTO_APPROVE, false) as boolean;
  }

  getConfigValue(key: ConfigKey, defaultValue: unknown): unknown {
    return this._config.get(key) ?? defaultValue;
  }

  setConfigValue(key: ConfigKey, value: unknown): void {
    this._config.set(key, value);
    this.emit(AgentEvents.CONFIG_CHANGE, key, value);
  }

  async submitMessage(): Promise<void> {}

  cancelStreaming(): void {}

  loadSkills(): Promise<boolean> {
    return Promise.resolve(true);
  }
}
interface Harness {
  acp: AcpV2;
  agent: ClientContext;
  updates: UpdateSessionNotification[];
  fakes: FakeAgent[];
  close: () => void;
}

// Manually pumped pipe instead of two TransformStreams: a TransformStream
// side stays open when the peer connection closes, so a dropped client could
// never be simulated.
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
        // The agent may already have torn this pipe down.
      }
    },
  };
}

function makeHarness(): Harness {
  const fakes: FakeAgent[] = [];
  const acp = new AcpV2({
    agentFactory: factoryProps => {
      const fake = new FakeAgent(factoryProps);
      fakes.push(fake);
      return fake as unknown as Agent;
    },
  });

  const updates: UpdateSessionNotification[] = [];
  const clientApp = client({ name: 'test-client' });
  clientApp.onNotification('session/update', ctx => {
    updates.push(ctx.params);
  });

  const pipe = connectOverPipe(acp, clientApp);

  return {
    acp,
    agent: pipe.agent,
    updates,
    fakes,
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

function configOptionUpdatesOf(updates: UpdateSessionNotification[]) {
  return updates
    .map(update => update.update)
    .filter(
      (
        update
      ): update is Extract<
        UpdateSessionNotification['update'],
        { sessionUpdate: 'config_option_update' }
      > => update.sessionUpdate === 'config_option_update'
    );
}

describe('ACP config options', () => {
  describe('session/new', () => {
    it('returns the model, reasoning effort and auto-approve options to every client', async () => {
      const { agent, close } = makeHarness();
      await initialize(agent);

      const response = await agent.request('session/new', {
        cwd: TEST_CWD,
        mcpServers: [],
      });

      // Provider-bound models (e.g. TensorX when an API key is present) carry
      // a LanguageModel instance as their id and cannot be an ACP value, so
      // only string-addressable catalog entries are selectable.
      const catalog = getModelCatalog().filter(
        model => typeof model.id === 'string'
      );
      expect(response.configOptions).toEqual([
        {
          configId: 'model',
          name: 'Model',
          category: 'model',
          type: 'select',
          currentValue: DEFAULT_MODEL.id,
          options: catalog.map(model => ({
            value: model.id,
            name: model.label,
          })),
        },
        {
          configId: 'reasoning_effort',
          name: 'Reasoning effort',
          category: 'thought_level',
          type: 'select',
          currentValue: 'medium',
          options: [
            { value: 'none', name: 'none' },
            { value: 'minimal', name: 'minimal' },
            { value: 'low', name: 'low' },
            { value: 'medium', name: 'medium' },
            { value: 'high', name: 'high' },
            { value: 'xhigh', name: 'xhigh' },
            { value: 'max', name: 'max' },
          ],
        },
        {
          configId: 'auto_approve',
          name: 'Auto-approve',
          type: 'boolean',
          description: 'Run tool calls without asking for approval.',
          currentValue: false,
        },
      ]);
      close();
    });
  });

  describe('session/set_config_option', () => {
    it('applies a model selection to the agent and echoes it in the response', async () => {
      const { agent, fakes, close } = makeHarness();
      await initialize(agent);
      const sessionId = await newSession(agent);

      const response = await agent.request('session/set_config_option', {
        sessionId,
        configId: 'model',
        type: 'id',
        value: 'anthropic/claude-opus-4.6',
      });

      const fake = fakes[0];
      expect(fake).toBeDefined();
      expect(
        response.configOptions.find(option => option.configId === 'model')
      ).toMatchObject({ currentValue: 'anthropic/claude-opus-4.6' });
      expect(fake!.model.id).toBe('anthropic/claude-opus-4.6');
      close();
    });

    it('applies a reasoning effort selection to the agent and echoes it in the response', async () => {
      const { agent, fakes, close } = makeHarness();
      await initialize(agent);
      const sessionId = await newSession(agent);

      const response = await agent.request('session/set_config_option', {
        sessionId,
        configId: 'reasoning_effort',
        type: 'id',
        value: 'high',
      });

      const fake = fakes[0];
      expect(fake).toBeDefined();
      expect(
        response.configOptions.find(
          option => option.configId === 'reasoning_effort'
        )
      ).toMatchObject({ currentValue: 'high' });
      expect(fake!.reasoningEffort).toBe('high');
      close();
    });

    it('applies the auto-approve toggle to the agent and echoes it in the response', async () => {
      const { agent, fakes, close } = makeHarness();
      await initialize(agent);
      const sessionId = await newSession(agent);

      const response = await agent.request('session/set_config_option', {
        sessionId,
        configId: 'auto_approve',
        type: 'boolean',
        value: true,
      });

      const fake = fakes[0];
      expect(fake).toBeDefined();
      expect(
        response.configOptions.find(
          option => option.configId === 'auto_approve'
        )
      ).toMatchObject({ currentValue: true });
      expect(fake!.autoApprove).toBe(true);
      close();
    });

    it('rejects a boolean payload for a select option with invalid params', async () => {
      const { agent, close } = makeHarness();
      await initialize(agent);
      const sessionId = await newSession(agent);

      await expect(
        agent.request('session/set_config_option', {
          sessionId,
          configId: 'reasoning_effort',
          type: 'boolean',
          value: true,
        })
      ).rejects.toMatchObject({ code: -32602 });

      close();
    });

    it('rejects a value-id payload for the boolean option with invalid params', async () => {
      const { agent, fakes, close } = makeHarness();
      await initialize(agent);
      const sessionId = await newSession(agent);

      await expect(
        agent.request('session/set_config_option', {
          sessionId,
          configId: 'auto_approve',
          type: 'id',
          value: 'on',
        })
      ).rejects.toMatchObject({ code: -32602 });

      expect(fakes[0]!.autoApprove).toBe(false);
      close();
    });

    it('rejects an unknown option id with invalid params', async () => {
      const { agent, close } = makeHarness();
      await initialize(agent);
      const sessionId = await newSession(agent);

      await expect(
        agent.request('session/set_config_option', {
          sessionId,
          configId: 'ignored_files',
          type: 'id',
          value: 'node_modules',
        })
      ).rejects.toMatchObject({ code: -32602 });

      close();
    });

    it('rejects an unknown select value with invalid params', async () => {
      const { agent, close } = makeHarness();
      await initialize(agent);
      const sessionId = await newSession(agent);

      await expect(
        agent.request('session/set_config_option', {
          sessionId,
          configId: 'model',
          type: 'id',
          value: 'not-a-model',
        })
      ).rejects.toMatchObject({ code: -32602 });

      await expect(
        agent.request('session/set_config_option', {
          sessionId,
          configId: 'reasoning_effort',
          type: 'id',
          value: 'ultra',
        })
      ).rejects.toMatchObject({ code: -32602 });

      close();
    });

    it('emits a config_option_update carrying the new full option set', async () => {
      const { agent, updates, close } = makeHarness();
      await initialize(agent);
      const sessionId = await newSession(agent);

      await agent.request('session/set_config_option', {
        sessionId,
        configId: 'reasoning_effort',
        type: 'id',
        value: 'low',
      });

      await vi.waitFor(() =>
        expect(configOptionUpdatesOf(updates)).toHaveLength(1)
      );
      const update = configOptionUpdatesOf(updates)[0]!;
      expect(update).toMatchObject({
        sessionUpdate: 'config_option_update',
        configOptions: [
          { configId: 'model', type: 'select' },
          { configId: 'reasoning_effort', type: 'select', currentValue: 'low' },
          { configId: 'auto_approve', type: 'boolean', currentValue: false },
        ],
      });
      close();
    });
  });

  describe('config change forwarding', () => {
    it('forwards a MODEL_CHANGE raised outside a request as config_option_update', async () => {
      const { agent, fakes, updates, close } = makeHarness();
      await initialize(agent);
      const sessionId = await newSession(agent);

      const model = getModelCatalog().find(
        candidate => candidate.id === 'xai/grok-4'
      );
      expect(model).toBeDefined();
      fakes[0]!.model = model!;

      await vi.waitFor(() =>
        expect(configOptionUpdatesOf(updates)).toHaveLength(1)
      );
      expect(updates[0]!.sessionId).toBe(sessionId);
      expect(
        configOptionUpdatesOf(updates)[0]!.configOptions.find(
          option => option.configId === 'model'
        )
      ).toMatchObject({ currentValue: 'xai/grok-4' });
      close();
    });
  });

  describe('config options reach the next turn', () => {
    function successfulStream() {
      return {
        stream: (async function* emptyStream() {})(),
        steps: Promise.resolve([{ response: { messages: [] } }]),
        finalStep: Promise.resolve({ usage: {} }),
      } as never;
    }

    /** The props of the nth recorded `streamText` call. */
    function streamTextProps(call: number): {
      model: string;
      reasoning: string;
    } {
      return streamTextMock.mock.calls[call]![0] as {
        model: string;
        reasoning: string;
      };
    }

    function realAgentHarness(): { agent: ClientContext; close: () => void } {
      const acp = new AcpV2({});
      const clientApp = client({ name: 'test-client' });
      const pipe = connectOverPipe(acp, clientApp);
      return { agent: pipe.agent, close: pipe.close };
    }

    beforeEach(() => {
      streamTextMock.mockReset();
      streamTextMock.mockImplementation(successfulStream);
    });

    it('changes the model used by the next turn', async () => {
      const { agent, close } = realAgentHarness();
      await initialize(agent);
      const sessionId = await newSession(agent);
      await agent.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: 'first' }],
      });
      expect(streamTextMock).toHaveBeenCalledTimes(1);
      expect(streamTextProps(0).model).toBe(DEFAULT_MODEL.id);

      await agent.request('session/set_config_option', {
        sessionId,
        configId: 'model',
        type: 'id',
        value: 'anthropic/claude-opus-4.6',
      });
      await agent.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: 'second' }],
      });

      expect(streamTextMock).toHaveBeenCalledTimes(2);
      expect(streamTextProps(1).model).toBe('anthropic/claude-opus-4.6');
      close();
    });

    it('changes the streamText reasoning effort of the next turn', async () => {
      const { agent, close } = realAgentHarness();
      await initialize(agent);
      const sessionId = await newSession(agent);
      await agent.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: 'first' }],
      });
      expect(streamTextMock).toHaveBeenCalledTimes(1);
      expect(streamTextProps(0).reasoning).toBe('medium');

      await agent.request('session/set_config_option', {
        sessionId,
        configId: 'reasoning_effort',
        type: 'id',
        value: 'high',
      });
      await agent.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: 'second' }],
      });

      expect(streamTextMock).toHaveBeenCalledTimes(2);
      expect(streamTextProps(1).reasoning).toBe('high');
      close();
    });
  });
});

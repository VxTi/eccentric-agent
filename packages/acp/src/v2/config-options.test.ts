import {
  client,
  type ClientContext,
  type UpdateSessionNotification,
} from '@agentclientprotocol/sdk/experimental/v2';
import { DEFAULT_MODEL, getModelCatalog } from '@eccentric-agent/core';
import {
  mockAgent,
  mockAgentInstance,
  mockSuccessfulStream,
} from '@eccentric-agent/core/__testutils__/agent-fixtures';
import { type MockAgent } from '@eccentric-agent/core/__testutils__/mock-agent';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AcpV2 } from './acp';
import {
  TEST_CWD,
  connectOverPipe,
  initializeV2,
  newSession,
} from '../__testutils__';

const { streamTextMock } = vi.hoisted(() => ({ streamTextMock: vi.fn() }));

vi.mock('ai', async importOriginal => {
  const actual = await importOriginal<typeof import('ai')>();
  return { ...actual, streamText: streamTextMock };
});

interface Harness {
  acp: AcpV2;
  agent: ClientContext;
  updates: UpdateSessionNotification[];
  mocks: MockAgent[];
  close: () => void;
}

function makeHarness(): Harness {
  const mocks: MockAgent[] = [];
  const acp = new AcpV2({
    agentFactory: factoryProps => {
      const mock = mockAgent({ ...factoryProps, model: DEFAULT_MODEL });
      mocks.push(mock);
      return mockAgentInstance(mock);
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
    agent: pipe.connection.agent,
    updates,
    mocks,
    close: pipe.close,
  };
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
      await initializeV2(agent);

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
      const { agent, mocks, close } = makeHarness();
      await initializeV2(agent);

      const sessionId = await newSession(agent);

      const response = await agent.request('session/set_config_option', {
        sessionId,
        configId: 'model',
        type: 'id',
        value: 'anthropic/claude-opus-4.6',
      });

      const mock = mocks[0];
      expect(mock).toBeDefined();
      expect(
        response.configOptions.find(option => option.configId === 'model')
      ).toMatchObject({ currentValue: 'anthropic/claude-opus-4.6' });
      expect(mock!.model.id).toBe('anthropic/claude-opus-4.6');
      close();
    });

    it('applies a reasoning effort selection to the agent and echoes it in the response', async () => {
      const { agent, mocks, close } = makeHarness();
      await initializeV2(agent);

      const sessionId = await newSession(agent);

      const response = await agent.request('session/set_config_option', {
        sessionId,
        configId: 'reasoning_effort',
        type: 'id',
        value: 'high',
      });

      const mock = mocks[0];
      expect(mock).toBeDefined();
      expect(
        response.configOptions.find(
          option => option.configId === 'reasoning_effort'
        )
      ).toMatchObject({ currentValue: 'high' });
      expect(mock!.reasoningEffort).toBe('high');
      close();
    });

    it('applies the auto-approve toggle to the agent and echoes it in the response', async () => {
      const { agent, mocks, close } = makeHarness();
      await initializeV2(agent);

      const sessionId = await newSession(agent);

      const response = await agent.request('session/set_config_option', {
        sessionId,
        configId: 'auto_approve',
        type: 'boolean',
        value: true,
      });

      const mock = mocks[0];
      expect(mock).toBeDefined();
      expect(
        response.configOptions.find(
          option => option.configId === 'auto_approve'
        )
      ).toMatchObject({ currentValue: true });
      expect(mock!.autoApprove).toBe(true);
      close();
    });

    it('rejects a boolean payload for a select option with invalid params', async () => {
      const { agent, close } = makeHarness();
      await initializeV2(agent);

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
      const { agent, mocks, close } = makeHarness();
      await initializeV2(agent);

      const sessionId = await newSession(agent);

      await expect(
        agent.request('session/set_config_option', {
          sessionId,
          configId: 'auto_approve',
          type: 'id',
          value: 'on',
        })
      ).rejects.toMatchObject({ code: -32602 });

      expect(mocks[0]!.autoApprove).toBe(false);
      close();
    });

    it('rejects an unknown option id with invalid params', async () => {
      const { agent, close } = makeHarness();
      await initializeV2(agent);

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
      await initializeV2(agent);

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
      await initializeV2(agent);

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
    it('forwards a model config change raised outside a request as config_option_update', async () => {
      const { agent, mocks, updates, close } = makeHarness();
      await initializeV2(agent);

      const sessionId = await newSession(agent);

      const model = getModelCatalog().find(
        candidate => candidate.id === 'xai/grok-4'
      );
      expect(model).toBeDefined();
      mocks[0]!.model = model!;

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
      return { agent: pipe.connection.agent, close: pipe.close };
    }

    beforeEach(() => {
      streamTextMock.mockReset();
      streamTextMock.mockImplementation(() => mockSuccessfulStream());
    });

    it('changes the model used by the next turn', async () => {
      const { agent, close } = realAgentHarness();
      await initializeV2(agent);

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
      await initializeV2(agent);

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

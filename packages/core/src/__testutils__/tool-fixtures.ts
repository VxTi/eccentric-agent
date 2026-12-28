import type { ToolSet } from 'ai';
import * as z from 'zod';
import { Modality } from '../models/types';
import { Result, optional, toDisposable } from '@eccentric-agent/utils';
import { Notifier, type NotifierChannel } from '../events/notifier';
import type { LanguageServer } from '../lsp/server';
import type { IAgent } from '../agent-base';
import { ContextStore } from '../context-store';
import { AgentMemory } from '../agent-memory';
import { TaskList } from '../tasks';
import type { StatefulAgentSkill } from '../skills/model';
import { mockSession } from './session-fixtures';
import type {
  ToolChannelParams,
  ToolContext,
  ToolExecutionResult,
  ToolHostContext,
} from '../tools/common';
import {
  createTool,
  type IToolDefinition,
  type SomeTool,
} from '../tools/tool-definition';

/** Notifier whose `subscribe` also records every subscribed message. */
export class RecordingNotifier extends Notifier {
  public readonly messages: unknown[] = [];

  constructor() {
    super();
  }

  public override subscribe<T>(
    channelId: string,
    cb: (message: T) => void
  ): NotifierChannel<T> {
    return super.subscribe(channelId, (message: T) => {
      this.messages.push(message);
      cb(message);
    });
  }
}

/** Executes a tool from a built tool set with canned AI SDK call context. */
export async function executeTool(
  toolSet: ToolSet,
  internalName: string,
  options: { abortSignal?: AbortSignal } = {}
): Promise<ToolExecutionResult> {
  const { execute } = toolSet[internalName]!;
  return (await execute!(
    {},
    { toolCallId: 'test-call', messages: [], context: {}, ...options }
  )) as ToolExecutionResult;
}

export interface TestToolOverrides {
  internalName?: string;
  name?: string;
  description?: string;
  quiet?: boolean;
  requiresModality?: Modality[];
  requiresApproval?: IToolDefinition['requiresApproval'];
  onOptionSelect?: IToolDefinition['onOptionSelect'];
  handle?: IToolDefinition['handle'];
  inputToString?: IToolDefinition['inputToString'];
  outputToString?: IToolDefinition['outputToString'];
}

/**
 * Builds a minimal `createTool` tool: empty zod schemas, a succeeding handle
 * and `${name} input/output notice` strings, overridable per test.
 */
export function makeTestTool(overrides: TestToolOverrides = {}): SomeTool {
  const { name, description, handle, inputToString, outputToString, ...rest } =
    overrides;
  const toolName = name ?? overrides.internalName ?? 'test_tool';
  return createTool({
    ...rest,
    internalName: overrides.internalName ?? 'test_tool',
    name: toolName,
    description: description ?? `Description of ${toolName}`,
    inputSchema: z.object({}),
    outputSchema: z.object({}),
    handle: handle ?? (() => Result.Ok({ data: { ok: true } })),
    inputToString: inputToString ?? (() => `${toolName} input notice`),
    outputToString: outputToString ?? (() => `${toolName} output notice`),
  });
}

const MOCK_TOOL_CHANNEL_ID = 'mock-tool-channel';

const MOCK_AGENT_CWD = '/tmp/eccentric-agent-tests';

export function mockToolContext(
  updates: Partial<ToolContext> = {}
): ToolContext {
  const notifier: Notifier = new RecordingNotifier();
  const session = mockSession();
  const agent: IAgent = {
    session,
    cwd: MOCK_AGENT_CWD,
    context: new ContextStore(MOCK_AGENT_CWD),
    memory: new AgentMemory(MOCK_AGENT_CWD),
    taskList: new TaskList(),
    notifier,
    toolset: {},
    onStatusReport: undefined,
    autoApprove: false,
    model: {
      id: 'test-model',
      label: 'Test Model',
      contextWindow: 128_000,
      modalities: [Modality.TEXT],
    },
    events: {
      emitMessage() {},
      emitReasoningDelta() {},
    },
    skills: [],
    getSkillByName: () => optional<StatefulAgentSkill>(),
    activateSkill() {},
    deactivateSkill() {},
    getConfigValue: (_key, defaultValue) => defaultValue,
    setConfigValue() {},
    onConfigChange: () => toDisposable(() => undefined),
    listen: () => toDisposable(() => undefined),
    getSystemPrompt: () => Promise.resolve(''),
    interrupt() {},
  };

  const host: ToolHostContext = {
    sessionId: session.id,
    lifetimeSignal: session.lifetimeController.signal,
    mcpServers: [],
    getActiveLspServer: () => optional<LanguageServer>(),
    activateLspServer: () => Promise.resolve(),
    requestInput: () =>
      Promise.reject(new Error('requestInput is not mocked for this test')),
  };

  return {
    agent,
    host,
    channel: notifier.subscribe<ToolChannelParams>(
      MOCK_TOOL_CHANNEL_ID,
      () => undefined
    ),
    signal: new AbortController().signal,
    ...updates,
  };
}

import type { ToolSet } from 'ai';
import * as z from 'zod';
import { type Modality } from '../models/types';
import { Result, optional, type FilePath } from '@eccentric-agent/utils';
import {
  ChannelRegistry,
  type Channel,
  type ChannelNotifierFn,
} from '../events/channel-registry';
import type { LanguageServer } from '../lsp/server';
import type { Session } from '../session';
import { mockAgent } from './agent-fixtures';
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
export class RecordingNotifier extends ChannelRegistry {
  public readonly messages: unknown[] = [];

  constructor() {
    super();
  }

  public override subscribe<T>(
    channelId: string,
    cb: ChannelNotifierFn<T>
  ): Channel<T> {
    return super.subscribe(channelId, (message: T, channel: Channel<T>) => {
      this.messages.push(message);
      cb(message, channel);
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

const MOCK_AGENT_CWD = '/tmp/eccentric-agent-tests' as FilePath;

/** Tool host context bound to the given session, overridable per test. */
export function mockToolHostContext(
  session: Session,
  updates: Partial<ToolHostContext> = {}
): ToolHostContext {
  return {
    sessionId: session.id,
    lifetimeSignal: session.lifetimeController.signal,
    mcpServers: [],
    getActiveLspServer: () => optional<LanguageServer>(),
    activateLspServer: () => Promise.resolve(),
    resolveLspServer: () => Promise.resolve(optional<string>()),
    requestInput: () =>
      Promise.reject(new Error('requestInput is not mocked for this test')),
    ...updates,
  };
}

export function mockToolContext(
  updates: Partial<ToolContext> = {}
): ToolContext {
  const agent = mockAgent({ cwd: MOCK_AGENT_CWD });
  const session = agent.session;

  const host = mockToolHostContext(session);

  return {
    agent,
    host,
    channel: agent.notifier.subscribe<ToolChannelParams>(
      MOCK_TOOL_CHANNEL_ID,
      () => undefined
    ),
    signal: new AbortController().signal,
    ...updates,
  };
}

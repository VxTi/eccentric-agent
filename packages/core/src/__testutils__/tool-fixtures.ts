import type { ToolSet } from 'ai';
import * as z from 'zod';
import type { Modality } from '../models/types';
import type { Session } from '../session/session';
import { Result } from '@eccentric-agent/utils';
import { Notifier, type NotifierChannel } from '../events/notifier';
import type { ToolExecutionResult } from '../tools/common';
import {
  createTool,
  type IToolDefinition,
  type SomeTool,
} from '../tools/tool-definition';
import { mockSession } from './session-fixtures';

/** Notifier whose `subscribe` also records every subscribed message. */
export class RecordingNotifier extends Notifier {
  public readonly messages: unknown[] = [];

  constructor(session: Session = mockSession()) {
    super(session);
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

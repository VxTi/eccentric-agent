import type { Notifier, NotifierChannel } from '../events/notifier';
import { type Modality } from '../models/types';
import { type Session } from '../session/session';
import type {
  ApproveToolUseProps,
  FileContentPart,
  ToolApprovalResult,
  ToolExecutionResult,
  ToolResultOutput,
} from './common';
import {
  tool as aiSdk_createTool,
  type JSONValue,
  type Tool,
  type ToolExecutionOptions,
  type ToolSet,
} from 'ai';
import { isNil, isNonEmptyArray } from '@vxti/typed';
import chalk from 'chalk';
import { v7 as uuid } from 'uuid';
import { emitMessage } from '../events/emitters/messaging';
import { requestUserInput } from '../events/emitters/user-input';
import { Result, Color, MessageType } from '@eccentric-agent/utils';
import type { AgentBase } from '../agent-base';
import {
  type SomeTool,
  type ToolArtifact,
  type ToolChannelParams,
  ToolSelectionOption,
} from './tool-definition';

/**
 * Runs the approval flow for a single tool invocation: consults the tool's
 * `requiresApproval`, prompts the user when needed, and applies the chosen
 * option via `onOptionSelect` (whose side effects — e.g. shell's persisted
 * "trust this command" — must run on every path that executes the tool).
 * Returns `true` when execution may proceed.
 *
 * Shared between the primary agent loop and sub-agents so delegated tools are
 * gated by exactly the same prompts as inline ones.
 */
export async function approveToolUse({
  tool,
  input,
  channel,
  signal,
  timeoutMs,
  agent,
}: ApproveToolUseProps): Promise<ToolApprovalResult> {
  if (!(await tool.requiresApproval({ input, channel, agent }))) {
    return { approved: true };
  }

  const approvalRequest = await tool.approvalOptions({ agent, input, channel });
  const inputRequestResult = await requestUserInput({
    title: approvalRequest.title ?? 'Approval required',
    description:
      approvalRequest.description ??
      `Tool \`${tool.name}\` requires approval:\n\n${tool.formatArguments(input)}`,
    options: approvalRequest.options.map(opt => ({
      label: opt.text,
      value: opt.option,
    })),
    allowMultiple: false,
    cancellable: true,
    toolCallId: channel.channelId,
    session: channel.session,
    signal,
    timeoutMs,
  })
    .then(res => res[0])
    .catch(error => {
      if (!signal?.aborted) throw error;
      return undefined;
    });

  if (!inputRequestResult) {
    return {
      approved: false,
      reason:
        'Approval request was cancelled because the agent stream was aborted.',
    };
  }

  if (inputRequestResult.cancelled) {
    return {
      approved: false,
      reason: 'User cancelled approval request',
    };
  }
  const selectionOption = await tool.onOptionSelect({
    agent,
    input,
    option: inputRequestResult.value,
    channel,
  });

  if (selectionOption === ToolSelectionOption.DENY) {
    return {
      approved: false,
      reason: chalk.red(`User denied permission to run ${tool.name}`),
    };
  }

  return { approved: true };
}

export function makeToolSet(
  tools: SomeTool[],
  notifier: Notifier,
  signal: AbortSignal,
  agent: AgentBase
): ToolSet {
  const { modalities } = agent.model;
  return Object.fromEntries(
    tools
      .filter(tool => supportsRequiredModalities(tool, modalities))
      .map(tool => [tool.internalName, makeTool(tool, notifier, signal, agent)])
  );
}

/** Stamps a tool-channel notice as the tool-call message protocol surfaces
 *  consume and emits it for the owning session. Shared between the primary
 *  agent's toolset and sub-agents so both produce identical messages. */
export function emitToolCallMessage(
  session: Session,
  tool: SomeTool,
  call: { input: unknown; toolCallId: string },
  message: ToolChannelParams
): void {
  emitMessage(session, {
    ...message,
    type: MessageType.TOOL_CALL,
    // Mark every message from a tool channel so the UI can collapse
    // consecutive completed tool calls into a single line.
    toolCallId: tool.internalName,
    content: message.content.trim(),
    id: call.toolCallId,
    // Protocol surfaces (ACP rawInput) mirror the arguments on every
    // lifecycle message; never reaches the model context.
    input: toRawValue(call.input),
  });
}

/** Runs one tool call on its per-call channel: queues the input notice, asks
 *  for approval, re-announces execution once approved, and reports the
 *  outcome. Returns the tool's `Result` envelope; the caller decides what the
 *  model sees.
 *
 *  Shared between the primary agent's toolset and sub-agents so both produce
 *  identical channel traffic. */
export async function runToolCall({
  tool,
  input,
  channel,
  agent,
  signal,
  timeoutMs,
}: {
  tool: SomeTool;
  input: unknown;
  channel: NotifierChannel<ToolChannelParams>;
  agent: AgentBase;
  signal: AbortSignal;
  timeoutMs?: number;
}): Promise<ToolExecutionResult> {
  const quiet = tool.quiet === true;
  const loadingNotice = tool.inputToString({ agent, input, channel });

  // The queued notice goes out before approval, so a permission request never
  // references a tool call the client has not seen; the repeated one announces
  // the start of execution after it.
  if (!quiet) {
    channel.notify({ loading: true, content: loadingNotice });
  }

  const approvalResult = await approveToolUse({
    tool,
    input,
    channel,
    signal,
    timeoutMs,
    agent,
  });
  if (!approvalResult.approved) {
    channel.notify({
      failure: true,
      loading: false,
      content: approvalResult.reason,
    });
    return Result.Error(approvalResult.reason);
  }

  if (!quiet) {
    channel.notify({ loading: true, content: loadingNotice });
  }

  const result = await Result.trySafe(() =>
    tool.handle({ input, channel, signal, agent })
  );

  if (!result.ok) {
    channel.notify({
      loading: false,
      failure: true,
      content: chalk.red(`\`${tool.name}\` failed: ${result.error.trim()}`),
    });
  } else if (!quiet) {
    const { data: output, context = {} } = result.data;

    channel.notify({
      loading: false,
      content: `${chalk.hex(Color.PRIMARY_FG)('→')} ${tool
        .outputToString({ agent, output, channel, context })
        .trim()}`,
      parts: tool.outputToParts?.({ agent, output, channel, context }),
      output: toRawValue(output),
    });
  }

  return result;
}

function makeTool(
  tool: SomeTool,
  notifier: Notifier,
  fallbackSignal: AbortSignal,
  agent: AgentBase
): Tool {
  const { description, inputSchema } = tool;
  // `outputSchema` is deliberately not forwarded: `execute` resolves to a
  // `Result` envelope, so the tool's `TOut` schema would no longer describe
  // what the SDK sees as the tool output — and it would not type-check
  // against the `ToolExecutionResult` OUTPUT generic below.
  return aiSdk_createTool<unknown, ToolExecutionResult, Record<string, never>>({
    description,
    inputSchema,
    toModelOutput: ({ output }) => toModelToolOutput({ output }),
    execute: async (
      input: unknown,
      { abortSignal }: ToolExecutionOptions<Record<string, never>>
    ) => {
      // The SDK forwards the call's abort signal (the per-turn controller for
      // the primary agent), so interrupting a turn also cancels in-flight
      // tools and their sub-agents. The toolset-level signal only covers
      // executions outside a stream.
      const signal = abortSignal ?? fallbackSignal;
      const toolCallId = uuid();

      const channel = notifier.subscribe(
        toolCallId,
        (message: ToolChannelParams) =>
          emitToolCallMessage(
            channel.session,
            tool,
            { input, toolCallId },
            message
          )
      );

      // Safety net for a stale toolset reused after a model switch: the
      // toolset is filtered at build time, but `agent.model` is re-checked
      // here so an unmet tool can never execute.
      if (!supportsRequiredModalities(tool, agent.model.modalities)) {
        const reason = makeUnmetModalityReason(tool, agent.model.modalities);
        channel.notify({ failure: true, loading: false, content: reason });
        notifier.unsubscribe(toolCallId);
        return Result.Error(reason);
      }

      // The full `Result` is returned and `toModelOutput` decides what the
      // model sees: `data` only — `context` stays internal to the tool and
      // artifacts are delivered as file parts rather than raw JSON.
      try {
        return await runToolCall({ tool, input, channel, agent, signal });
      } finally {
        notifier.unsubscribe(toolCallId);
      }
    },
  });
}

/**
 * The tool's required modalities that the given model does not support.
 * Empty when the tool has no requirement (or an empty one).
 */
function getMissingModalities(
  tool: SomeTool,
  modalities: Modality[]
): Modality[] {
  const required = tool.requiresModality;
  if (isNil(required) || required.length === 0) return [];
  return required.filter(modality => !modalities.includes(modality));
}

/**
 * Whether the tool may run for a model exposing `modalities`: a tool without a
 * requirement always passes, otherwise every required modality must be
 * supported by the model.
 */
export function supportsRequiredModalities(
  tool: SomeTool,
  modalities: Modality[]
): boolean {
  return getMissingModalities(tool, modalities).length === 0;
}

function makeUnmetModalityReason(
  tool: SomeTool,
  modalities: Modality[]
): string {
  const listed = getMissingModalities(tool, modalities)
    .map(modality => `\`${modality}\``)
    .join(', ');
  return `Tool \`${tool.name}\` requires ${listed} modality support, which the selected model does not provide.`;
}

/**
 * Maps a tool execution result to what the model sees for the tool call:
 * `data` as JSON — or, when the result carries artifacts, the JSON-serialized
 * `data` followed by one file part per artifact. `context` is channel-only
 * metadata and never reaches the model.
 */
function toModelToolOutput({
  output,
}: {
  output: ToolExecutionResult;
}): ToolResultOutput {
  if (!output.ok) {
    return { type: 'json', value: output };
  }
  const { data, artifacts } = output.data;
  if (!isNonEmptyArray(artifacts)) {
    return { type: 'json', value: serializeToJson(data) };
  }
  return {
    type: 'content',
    value: [
      { type: 'text', text: JSON.stringify(data) },
      ...artifacts.map(artifact => toFileContentPart(artifact)),
    ],
  };
}

/**
 * Round-trips a value through JSON so an arbitrary tool payload satisfies the
 * SDK's `JSONValue`: `JSON.parse` is typed `any`, so this is the single
 * audited boundary where tool data is narrowed to a JSON value. Throws when
 * the value cannot be serialized at all.
 */
function serializeToJson(value: unknown): JSONValue {
  return JSON.parse(JSON.stringify(value)) as JSONValue;
}

/**
 * JSON round-trip of a tool payload carried on lifecycle messages (ACP
 * `rawInput`/`rawOutput`): non-serializable fields are dropped by the
 * serialization, and a payload that cannot be serialized at all is dropped
 * entirely.
 */
export function toRawValue(value: unknown): unknown {
  try {
    return serializeToJson(value);
  } catch {
    return undefined;
  }
}

function toFileContentPart(artifact: ToolArtifact): FileContentPart {
  return {
    type: 'file',
    data: { type: 'data', data: artifact.data },
    mediaType: artifact.mimeType,
  };
}

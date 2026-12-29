import type { IAgent } from '../agent-base';
import type { Modality } from '../models/types';
import type {
  FileContentPart,
  ToolApprovalResult,
  ToolContext,
  ToolExecutionResult,
  ToolHostContext,
  ToolResultOutput,
  ToolChannelParams,
  ToolArtifact,
} from './common';
import type { SomeTool } from './tool-definition';
import {
  tool as aiSdk_createTool,
  type JSONValue,
  type Tool,
  type ToolExecutionOptions,
  type ToolSet,
} from 'ai';
import { compact, isNil, isNonEmptyArray } from '@vxti/typed';
import chalk from 'chalk';
import { v7 as uuid } from 'uuid';
import { Result, Color, MessageType } from '@eccentric-agent/utils';
import { ToolSelectionOption } from './tool-definition';

interface ToolCallProps {
  tool: SomeTool;
  input: unknown;
  toolContext: ToolContext;
  timeoutMs?: number;
}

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
  toolContext,
  timeoutMs,
}: ToolCallProps): Promise<ToolApprovalResult> {
  const { host, signal } = toolContext;
  if (!(await tool.requiresApproval({ input, toolContext }))) {
    return { approved: true };
  }

  const approvalRequest = await tool.approvalOptions({ input, toolContext });
  const inputRequestResult = await host
    .requestInput(
      {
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
        toolCallId: toolContext.channel.channelId,
      },
      { signal, timeoutMs }
    )
    .then(res => res[0])
    .catch(error => {
      if (!signal.aborted) throw error;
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
    input,
    option: inputRequestResult.value,
    toolContext,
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
  agent: IAgent,
  host: ToolHostContext
): ToolSet {
  const { modalities } = agent.model;
  return Object.fromEntries(
    tools
      .filter(tool => supportsRequiredModalities(tool, modalities))
      .map(tool => [tool.internalName, makeTool(tool, agent, host)])
  );
}

/** Stamps a tool-channel notice as the tool-call message protocol surfaces
 *  consume and emits it for the executing agent's session. Shared between the
 *  primary agent's toolset and sub-agents so both produce identical messages;
 *  a sub-agent's calls carry the child session id. */
export function emitToolCallMessage({
  agent,
  tool,
  input,
  toolCallId,
  payload,
}: {
  agent: IAgent;
  tool: SomeTool;
  input: unknown;
  toolCallId: string;
  payload: ToolChannelParams;
}): void {
  agent.events.emitMessage({
    ...payload,
    type: MessageType.TOOL_CALL,
    // Mark every message from a tool channel so the UI can collapse
    // consecutive completed tool calls into a single line.
    toolCallId: tool.internalName,
    content: payload.content.trim(),
    id: toolCallId,
    // Protocol surfaces (ACP rawInput) mirror the arguments on every
    // lifecycle message; never reaches the model context.
    input: toRawValue(input),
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
  toolContext,
  timeoutMs,
}: ToolCallProps): Promise<ToolExecutionResult> {
  const { channel } = toolContext;
  const quiet = tool.quiet === true;
  const loadingNotice = tool.inputToString({ input, toolContext });

  // The queued notice goes out before approval, so a permission request never
  // references a tool call the client has not seen; the repeated one announces
  // the start of execution after it.
  if (!quiet) {
    channel.notify({ loading: true, content: loadingNotice });
  }

  const approvalResult = await approveToolUse({
    tool,
    input,
    toolContext,
    timeoutMs,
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
    tool.handle({ input, toolContext })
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
        .outputToString({ output, toolContext, context })
        .trim()}`,
      parts: tool.outputToParts?.({ output, toolContext, context }),
      output: toRawValue(output),
    });
  }

  return result;
}

function makeTool(tool: SomeTool, agent: IAgent, host: ToolHostContext): Tool {
  const { description, inputSchema } = tool;
  const { notifier } = agent;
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
      // tools and their sub-agents. The host's lifetime signal additionally
      // covers executions outside a stream, e.g. during teardown.
      const toolCallId = uuid();

      const channel = notifier.subscribe<ToolChannelParams>(
        toolCallId,
        payload =>
          emitToolCallMessage({ agent, tool, input, toolCallId, payload })
      );

      // Safety net for a stale toolset reused after a model switch: the
      // toolset is filtered at build time, but `agent.model` is re-checked
      // here so an unmet tool can never execute.
      const modalities = agent.model.modalities;
      if (!supportsRequiredModalities(tool, modalities)) {
        const reason = makeUnmetModalityReason(tool, modalities);
        channel.notify({ failure: true, loading: false, content: reason });
        notifier.unsubscribe(toolCallId);
        return Result.Error(reason);
      }

      // The full `Result` is returned and `toModelOutput` decides what the
      // model sees: `data` only — `context` stays internal to the tool and
      // artifacts are delivered as file parts rather than raw JSON.
      try {
        return await runToolCall({
          tool,
          input,
          toolContext: {
            agent,
            host,
            channel,
            signal: AbortSignal.any(
              compact([abortSignal, host.lifetimeSignal])
            ),
          },
        });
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

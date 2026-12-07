import type { Notifier, NotifierChannel } from '../../events/notifier';
import { tool as createTool, type Tool, type ToolSet } from 'ai';
import chalk from 'chalk';
import { v7 as uuid } from 'uuid';
import { basicHighlightFormatting } from '../../../rendering/terminal-markdown-renderer/markdown-renderer';
import { emitMessage } from '../../events/emitters/messaging';
import { requestUserInput } from '../../events/emitters/user-input';
import { Result } from '@/utils';
import { MessageType } from '../../types/messages';
import type { AgentBase } from '../agent-base';
import {
  type SomeTool,
  type ToolChannelParams,
  ToolSelectionOption,
} from './tool-definition';

interface ToolApproval {
  approved: true;
  reason?: never;
}

interface ToolRejection {
  approved: false;
  reason: string;
}

export type ToolApprovalResult = ToolApproval | ToolRejection;

interface ApproveToolUseProps {
  tool: SomeTool;
  input: unknown;
  channel: NotifierChannel<ToolChannelParams>;
  signal?: AbortSignal;
  timeoutMs?: number;
  agent: AgentBase;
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
      reason: `User denied permission to run  \'${tool.name}\'`,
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
  return Object.fromEntries(
    tools.map(tool => [
      tool.internalName,
      makeTool(tool, notifier, signal, agent),
    ])
  );
}

function makeTool(
  tool: SomeTool,
  notifier: Notifier,
  signal: AbortSignal,
  agent: AgentBase
): Tool {
  const { description, inputSchema, outputSchema, name } = tool;
  return createTool({
    description,
    inputSchema,
    outputSchema,
    execute: async (input: unknown) => {
      const toolCallId = uuid();

      const channel = notifier.subscribe(
        toolCallId,
        (message: ToolChannelParams) => {
          emitMessage({
            ...message,
            type: MessageType.TOOL_CALL,
            // Mark every message from a tool channel so the UI can collapse
            // consecutive completed tool calls into a single line.
            toolCallId: tool.internalName,
            content: message.content.trim(),
            id: toolCallId,
          });
        }
      );

      const quiet = tool.quiet === true;

      if (!quiet) {
        channel.notify({
          loading: true,
          content: tool.inputToString({ agent, input, channel }),
        });
      }

      const approvalResult = await approveToolUse({
        tool,
        input,
        channel,
        signal,
        agent,
      });

      if (!approvalResult.approved) {
        channel.notify({
          failure: true,
          loading: false,
          content: approvalResult.reason,
        });
        notifier.unsubscribe(toolCallId);
        return Result.Error(approvalResult.reason);
      }

      const result = await Result.trySafe(() =>
        tool.handle({ agent, input, channel, signal })
      );

      if (!result.ok) {
        channel.notify({
          loading: false,
          failure: true,
          content: chalk.red(`\`${name}\` failed: ${result.error.trim()}`),
        });
      } else if (!quiet) {
        const { data: output, context = {} } = result.data;

        channel.notify({
          loading: false,
          content: `${basicHighlightFormatting('→')} ${tool
            .outputToString({ agent, output, channel, context })
            .trim()}`,
          parts: tool.outputToParts?.({ agent, output, channel, context }),
        });
      }

      notifier.unsubscribe(toolCallId);

      // Exclude metadata from result to omit from model context window.
      // Metadata is only present for passing data between functions within the same tool
      if (result.ok) return result.data.data;

      return result;
    },
  });
}

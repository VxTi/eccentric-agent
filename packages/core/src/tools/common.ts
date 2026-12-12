import type { ErrorResult, SuccessResult } from '@eccentric-agent/common';
import { type ToolResultPart } from 'ai';
import type { NotifierChannel } from '../events/notifier';
import { type AgentBase } from '../agent-base';
import type {
  SomeTool,
  ToolArtifact,
  ToolChannelParams,
} from './tool-definition';

/**
 * The success payload a tool's `handle` produces: the model-facing `data`,
 * channel-only `context`, and optional binary `artifacts`.
 */
export interface ToolExecutionPayload {
  data: object;
  context?: object;
  artifacts?: ToolArtifact[];
}

export type ToolExecutionResult =
  | SuccessResult<ToolExecutionPayload>
  | ErrorResult<string>;

interface ToolApproval {
  approved: true;
  reason?: never;
}

interface ToolRejection {
  approved: false;
  reason: string;
}

export type ToolApprovalResult = ToolApproval | ToolRejection;

export interface ApproveToolUseProps {
  tool: SomeTool;
  input: unknown;
  channel: NotifierChannel<ToolChannelParams>;
  signal?: AbortSignal;
  timeoutMs?: number;
  agent: AgentBase;
}

export type ToolResultOutput = ToolResultPart['output'];

export type ToolPartContent = Extract<ToolResultOutput, { type: 'content' }>;

export type FileContentPart = Extract<
  ToolPartContent['value'][number],
  { type: 'file' }
>;

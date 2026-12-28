import { isNil, type NonEmptyArray } from '@vxti/typed';
import type { ToolResultPart } from 'ai';
import type { Client } from '@modelcontextprotocol/client';
import type {
  Optional,
  PromiseResult,
  SuccessResult,
  ToolCallMessage,
  ErrorResult,
} from '@eccentric-agent/utils';
import type { IAgent } from '../agent-base';
import type { NotifierChannel } from '../events/notifier';
import type { SelectedInputOption, UserInputRequest } from '../events/events';
import type { LanguageServer } from '../lsp/server';
import type { McpServerConfig } from '../mcp/models';
import type { SessionId } from '../session/common';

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

export type ToolResultOutput = ToolResultPart['output'];

export type ToolPartContent = Extract<ToolResultOutput, { type: 'content' }>;

export type FileContentPart = Extract<
  ToolPartContent['value'][number],
  { type: 'file' }
>;

export interface ToolArtifact {
  /**
   * Artifact kind; more kinds (audio, video) may be added later.
   */
  type: 'image';
  /**
   * IANA media type of the artifact payload, e.g. image/png.
   */
  mimeType: string;
  /**
   * Payload encoded as base64.
   */
  data: string;
}

export type ToolChannelParams = Omit<
  ToolCallMessage,
  'id' | 'type' | 'toolCallId'
>;

/**
 * Structural view of a connected MCP server; the concrete `MCP` class stays
 * assignable to it while tool code keeps working against the subset it needs.
 */
export interface McpToolServer {
  readonly params: {
    name: string;
    config: McpServerConfig;
    client: Pick<Client, 'listTools' | 'callTool'>;
  };

  withAuth<T>(operation: () => Promise<T>): Promise<T>;
}

export type McpTool = PromiseResult<
  ReturnType<McpToolServer['params']['client']['listTools']>
>['tools'][number];

export function getMcpToolServer(
  name: string,
  mcpServers: readonly McpToolServer[]
): McpToolServer {
  const mcp = mcpServers.find(server => server.params.name === name);
  if (isNil(mcp)) {
    throw new Error(`MCP "${name}" was not found`);
  }
  return mcp;
}

export type InputRequest<T = string> = Omit<
  UserInputRequest<T>,
  'channelId' | 'sessionId' | 'cancellable'
> & { cancellable: true };

export interface ToolInputOptions {
  signal: AbortSignal;
  timeoutMs?: number;
}

export interface ToolHostContext {
  readonly sessionId: SessionId;
  readonly lifetimeSignal: AbortSignal;
  // Live view of the connected MCP servers: servers may connect or close
  // between tool calls, so tools must not cache this array.
  readonly mcpServers: readonly McpToolServer[];
  getActiveLspServer(name: string): Optional<LanguageServer>;
  activateLspServer(name: string): Promise<void>;
  requestInput<T>(
    request: InputRequest<T>,
    options: ToolInputOptions
  ): Promise<NonEmptyArray<SelectedInputOption<T>>>;
}

/** Child tools execute with their own agent but inherit the root host's
 *  services and input routing. */
export interface ToolContext {
  readonly agent: IAgent;
  readonly host: ToolHostContext;
  readonly channel: NotifierChannel<ToolChannelParams>;
  readonly signal: AbortSignal;
}

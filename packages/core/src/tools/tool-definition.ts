import type { MaybePromise, NonEmptyArray } from '@vxti/typed';
import type * as z from 'zod';
import type {
  MessagePart,
  ToolCallMessage,
  MakeOptional,
  Result,
} from '@eccentric-agent/utils';
import type { NotifierChannel } from '../events/notifier';
import type { AgentBase } from '../agent-base';
import { isBoolean, isNumber, isObject, isString } from 'lodash-es';
import chalk from 'chalk';
import { type Modality } from '../models/types';

export const enum ToolSelectionOption {
  ALLOW = 'allow',
  ALWAYS_ALLOW = 'always-allow',
  DENY = 'deny',
}

export interface ApprovalOption {
  option: ToolSelectionOption;
  text: string;
}

export interface ApprovalRequest {
  title?: string;
  description?: string;
  options: NonEmptyArray<ApprovalOption>;
}

export const DEFAULT_APPROVAL_OPTIONS: ApprovalRequest = {
  options: [
    { option: ToolSelectionOption.ALLOW, text: 'Approve' },
    { option: ToolSelectionOption.ALWAYS_ALLOW, text: 'Always approve' },
    { option: ToolSelectionOption.DENY, text: 'Deny' },
  ],
};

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

export type ToolCallResult<TData, TContext> = Result<
  { data: TData; context?: TContext; artifacts?: ToolArtifact[] },
  string
>;

export type ToolChannelParams = Omit<
  ToolCallMessage,
  'id' | 'type' | 'toolCallId'
>;

export type SomeTool = IToolDefinition;

/**
 * Coarse ACP tool-call category (mirrors `ToolKind` from
 * `@agentclientprotocol/sdk`); protocol surfaces map a tool's kind from this
 * field, so each built-in tool declares one explicitly.
 */
export type AcpToolKind =
  | 'read'
  | 'edit'
  | 'delete'
  | 'move'
  | 'search'
  | 'execute'
  | 'think'
  | 'fetch'
  | 'switch_mode'
  | 'other';

export interface IToolDefinition<
  TIn = unknown,
  TOut extends object = object,
  TInternalName extends string = string,
  TContext extends object = object,
> {
  readonly internalName: TInternalName;
  readonly name: string;
  readonly description: string;
  readonly inputSchema: z.ZodType<TIn>;
  readonly outputSchema: z.ZodType<TOut>;

  /**
   * Whether the tool should be executed quietly
   */
  readonly quiet?: boolean;

  /**
   * Coarse ACP tool-call category reported to protocol clients; `other` when
   * omitted.
   */
  readonly acpKind?: AcpToolKind;

  /**
   * Modalities the currently selected model must support for this tool to be
   * invocable. Tools with unmet modalities are excluded from the toolset.
   */
  readonly requiresModality?: Modality[];

  /**
   * @returns {@link DEFAULT_APPROVAL_OPTIONS} if not provided upon tool creation
   */
  approvalOptions(props: {
    input: TIn;
    channel: NotifierChannel<ToolChannelParams>;
    agent: AgentBase;
  }): MaybePromise<ApprovalRequest>;

  formatArguments(input: TIn): string;

  /**
   * @returns `false` if not provided upon tool creation
   */
  requiresApproval(props: {
    input: TIn;
    channel: NotifierChannel<ToolChannelParams>;
    agent: AgentBase;
  }): MaybePromise<boolean>;

  /**
   * @returns {@link ToolSelectionOption.ALLOW} if no function is provided
   */
  onOptionSelect(props: {
    input: NoInfer<TIn>;
    option: ToolSelectionOption;
    channel: NotifierChannel<ToolChannelParams>;
    agent: AgentBase;
  }): MaybePromise<ToolSelectionOption>;

  handle(props: {
    input: TIn;
    channel: NotifierChannel<ToolChannelParams>;
    signal: AbortSignal;
    agent: AgentBase;
  }): MaybePromise<ToolCallResult<TOut, TContext>>;

  inputToString(props: {
    input: TIn;
    channel: NotifierChannel<ToolChannelParams>;
    agent: AgentBase;
  }): string;

  outputToString(props: {
    output: TOut;
    channel: NotifierChannel<ToolChannelParams>;
    context: NoInfer<TContext>;
    agent: AgentBase;
  }): string;

  /**
   * Builds the structured rendering parts attached to the tool's completion
   * message, from `context`. Parts are the sole carrier of rendering-only
   * data such as diffs: `outputToString` must not embed the changed content.
   * Nothing returned here reaches the model context.
   * @returns `undefined` if not provided upon tool creation
   */
  outputToParts?(props: {
    output: TOut;
    channel: NotifierChannel<ToolChannelParams>;
    context: NoInfer<TContext>;
    agent: AgentBase;
  }): MessagePart[] | undefined;
}

type ToolProps<
  TIn extends object = object,
  TOut extends object = object,
  TInternalName extends string = string,
  TContext extends object = object,
> = MakeOptional<
  IToolDefinition<TIn, TOut, TInternalName, TContext>,
  'approvalOptions' | 'requiresApproval' | 'onOptionSelect' | 'formatArguments'
> & {};

export function createTool<
  TIn extends object = object,
  TOut extends object = object,
  TInternalName extends string = string,
  TContext extends object = object,
>(
  props: ToolProps<TIn, TOut, TInternalName, TContext>
): IToolDefinition<TIn, TOut, TInternalName, TContext> {
  const tool = {
    formatArguments: props.formatArguments ?? defaultArgFormatter,
    approvalOptions: props.approvalOptions ?? (() => DEFAULT_APPROVAL_OPTIONS),
    requiresApproval: props.requiresApproval ?? (() => false),
    onOptionSelect: props.onOptionSelect ?? (() => ToolSelectionOption.ALLOW),
  } as IToolDefinition<TIn, TOut, TInternalName, TContext>;
  // Copy descriptors instead of spreading so schema getters stay lazy —
  // tool files declare their schemas below the createTool call
  return Object.defineProperties(tool, Object.getOwnPropertyDescriptors(props));
}

const MAX_FORMATTED_ARGS_LENGTH = 2000;

function defaultArgFormatter(args: object): string {
  const serialized = stringifyArgs(args);
  const truncated =
    serialized.length > MAX_FORMATTED_ARGS_LENGTH
      ? `${serialized.slice(0, MAX_FORMATTED_ARGS_LENGTH)}…`
      : serialized;
  return `\`\`\`json\n${truncated}\n\`\`\``;
}

function stringifyArgs(args: object): string {
  const summarized = Object.entries(args).map(([key, value]) => {
    if (isObject(value)) return `${key}: ...`;

    if (isNumber(value) || isString(value) || isBoolean(value)) {
      return `${key}: ${value}`;
    }

    return `${key}: ${JSON.stringify(value)}`;
  });

  return summarized.map(line => chalk.dim(line)).join('\n\n');
}

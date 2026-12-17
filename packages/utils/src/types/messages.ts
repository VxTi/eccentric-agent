import type { SideBySideDiff } from '../diff-utils';
import type { MakeOptional } from './common';

export type ToolInternalId = string & {};

export enum MessageType {
  USER = 'user',
  ASSISTANT = 'assistant',
  GENERIC = 'generic',
  TOOL_CALL = 'tool-call',
  DEFERRED_TASK = 'deferred-task',
}

export enum DeferredTaskStatus {
  PENDING = 'pending',
  RUNNING = 'running',
  SUCCEEDED = 'succeeded',
  FAILED = 'failed',
}

export interface DeferredTask {
  goal: string;
  status: DeferredTaskStatus;
  /** The task agent's latest reported activity, shown as the task's status;
   *  absent means derive the label from `status`. */
  report?: string;
}

interface IMessage {
  id: string;
  content: string;
}

interface ILoadable {
  loading?: boolean;
}

export interface UserMessage extends IMessage {
  type: MessageType.USER;
  attachedFiles?: string[];
}

export interface AssistantMessage extends IMessage {
  type: MessageType.ASSISTANT;
}

export enum MessagePartType {
  TEXT = 'text',
  DIFF = 'diff',
}

export interface TextMessagePart {
  type: MessagePartType.TEXT;
  content: string;
}

export interface DiffMessagePart {
  type: MessagePartType.DIFF;
  /** The file the diff applies to. */
  path: string;
  /** Side-by-side rows pre-computed at emit time from the file contents; an
   *  empty list means no changes and renders nothing. */
  rows: SideBySideDiff[];
  /** Widest line number each side renders (0 when a side is empty); the
   *  renderer uses it to size the number columns. */
  lineCounts: { previous: number; current: number };
  /** Raw file contents the change replaced, when the emitter knows them;
   *  absent for parts built from pre-parsed rows (e.g. git diffs) and empty
   *  for a newly created file. */
  oldText?: string;
  /** Raw file contents the change produced, when the emitter knows them. */
  newText?: string;
  language?: string;
}

export type MessagePart = TextMessagePart | DiffMessagePart;

export interface ToolCallMessage extends IMessage, ILoadable {
  type: MessageType.TOOL_CALL;
  failure?: boolean;
  /** The tool's internal name: every tool-call message is stamped with it at
   *  emit time. */
  toolCallId: ToolInternalId;
  /** Set when this message is the parent-attributed flattened copy of a
   *  sub-agent's channel traffic, carrying the producing child's session id.
   *  Consumers that route child sessions by their own session ids use it to
   *  drop the duplicate. */
  childSessionId?: string;
  /** The call's parsed arguments, made JSON-serializable at emit time and
   *  dropped when they cannot be. Carried for protocol surfaces (ACP
   *  `rawInput`); never reaches the model context. */
  input?: unknown;
  /** The call's result data on completion, made JSON-serializable at emit
   *  time and dropped when it cannot be. Absent while the call runs or
   *  fails; never reaches the model context. */
  output?: unknown;
  /** Present on messages that aggregate (collapse) consecutive completed tool
   *  calls into a single line. */
  collapsed?: CollapsedToolCalls;
  /** Structured rendering parts for the UI, pre-computed at emit time and
   *  rendered below the parsed `content`. Absent for plain-text messages. */
  parts?: MessagePart[];
}

/** UI-only record of the tasks a tool deferred to sub-agents
 *  (`delegate_task`), keyed by task name. Emitted alongside the tool-call
 *  message it belongs to and updated in place, because all deferred-task
 *  messages of one tool execution share the same id. */
export interface DeferredTaskMessage {
  type: MessageType.DEFERRED_TASK;
  id: string;
  deferredTasks: Record<string, DeferredTask>;
  content?: never;
}

/** Plain notices: debug output, agent failures, interruptions, compaction
 *  notices, command feedback. Must never participate in tool-call collapsing. */
export interface GenericMessage extends IMessage, ILoadable {
  type: MessageType.GENERIC;
  failure?: boolean;
}

export interface CollapsedToolCalls {
  /** Total number of tool calls aggregated into this message. */
  count: number;
  /** Tool internal name → number of calls collapsed for that tool, in the
   *  order the tools first appeared. */
  tools: Partial<Record<ToolInternalId, number>>;
}

export type Message =
  | UserMessage
  | AssistantMessage
  | GenericMessage
  | ToolCallMessage
  | DeferredTaskMessage;

/** A `Message` with `id` optional, keeping each variant's own fields intact.
 *  Must distribute over the union: applying `MakeOptional` to the union
 *  directly collapses it and loses variant-specific fields. */
export type EmittableMessage<M extends Message = Message> = M extends unknown
  ? MakeOptional<M, 'id'>
  : never;

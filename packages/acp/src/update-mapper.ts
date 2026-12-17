import type {
  AgentContext,
  ClientSessionCapabilities,
  CompactionStatus,
  NoticeSeverity,
  PermissionOption,
  PermissionOptionKind,
  SessionUpdate,
  ToolCallContent,
  ToolCallLocation,
  ToolCallStatus,
} from '@agentclientprotocol/sdk';
import {
  type ContextUsageProps,
  type InputOption,
  type Session,
  type SomeTool,
  StatusFlag,
  ToolSelectionOption,
  toolRegistry,
} from '@eccentric-agent/core';
import {
  type AssistantMessage,
  type BitSet,
  type GenericMessage,
  MessagePartType,
  type Message,
  MessageType,
  type Optional,
  type ToolCallMessage,
  optional,
} from '@eccentric-agent/utils';
import { isNonEmptyArray, isNonEmptyString, isNotNil } from '@vxti/typed';
import { logSession } from './logger';

/** Everything a turn needs to map agent messages onto `session/update`s. */
export interface ForwardMessageState {
  client: AgentContext;
  session: Session;
  track: (notification: Promise<void>) => void;
  forwarded: Map<string, number>;
  announcedToolCalls: Set<string>;
  /** The client's `session.*` capabilities; absent means no support, in
   *  which case GENERIC notices stay plain assistant text. */
  sessionCapabilities?: ClientSessionCapabilities;
}

export function forwardMessage(
  message: Message,
  state: ForwardMessageState
): void {
  const { announcedToolCalls, client, forwarded, session, track } = state;
  if (message.type === MessageType.TOOL_CALL) {
    const announced = announcedToolCalls.has(message.id);
    announcedToolCalls.add(message.id);
    track(notifyToolCall(client, session, message, announced));
    return;
  }
  if (!isForwardableMessage(message)) return;

  // ASSISTANT deltas repeat the full accumulated content under one id, so
  // only the unseen suffix is forwarded; a GENERIC notice arrives complete
  // and the same logic forwards it exactly once per id.
  const forwardedLength = forwarded.get(message.id) ?? 0;
  const delta = message.content.slice(forwardedLength);
  if (delta.length === 0) return;

  forwarded.set(message.id, forwardedLength + delta.length);
  // A client advertising `session.notices` receives GENERIC messages as
  // `notice` updates — never as assistant text.
  if (
    message.type === MessageType.GENERIC &&
    isNotNil(state.sessionCapabilities?.notices)
  ) {
    track(notifyNotice(client, session, message));
    return;
  }
  track(notifyChunk(client, session, message.id, delta));
}

export function isForwardableMessage(
  message: Message
): message is AssistantMessage | GenericMessage {
  return (
    message.type === MessageType.ASSISTANT ||
    message.type === MessageType.GENERIC
  );
}

export async function notifyChunk(
  client: AgentContext,
  session: Session,
  messageId: string,
  text: string
): Promise<void> {
  await client.notify('session/update', {
    sessionId: session.sessionId,
    update: {
      sessionUpdate: 'agent_message_chunk',
      messageId,
      content: { type: 'text', text },
    },
  });
}

/** Maps core's per-call tool messages onto ACP's tool-call lifecycle: the
 *  first message announces the call as `pending` (queued, before approval)
 *  with the tool's display name, kind, file locations and raw arguments;
 *  a later loading message reports `in_progress`, and completion carries the
 *  tool's output as text content, raw output and diff blocks. */
export async function notifyToolCall(
  client: AgentContext,
  session: Session,
  message: ToolCallMessage,
  announced: boolean
): Promise<void> {
  const status = toolCallStatus(message, announced);
  const tool = toolDefinition(message.toolCallId);
  const locations = toolLocations(message);
  const update: SessionUpdate = announced
    ? {
        sessionUpdate: 'tool_call_update',
        toolCallId: message.id,
        status,
        content: toolCallContent(message),
        ...(isNonEmptyArray(locations) ? { locations } : {}),
        ...(isNotNil(message.output) ? { rawOutput: message.output } : {}),
      }
    : {
        sessionUpdate: 'tool_call',
        toolCallId: message.id,
        name: tool.hasValue() ? tool.value().name : message.toolCallId,
        kind: tool.hasValue() ? (tool.value().acpKind ?? 'other') : 'other',
        title: message.content,
        status,
        ...(isNonEmptyArray(locations) ? { locations } : {}),
        ...(isNotNil(message.input) ? { rawInput: message.input } : {}),
      };
  logSession(
    session.sessionId,
    'session/update',
    'sessionId',
    session.sessionId,
    'toolCallId',
    message.id,
    'status',
    status
  );
  await client.notify('session/update', {
    sessionId: session.sessionId,
    update,
  });
}

/** Maps core's per-step primary context snapshot onto ACP's `usage_update`:
 *  `used` is the absolute occupancy of the primary context window (the step's
 *  prompt plus its appended reply), `size` the active model's context window.
 *  Core has no pricing source, so `cost` is never sent. */
export async function notifyUsageUpdate(
  client: AgentContext,
  session: Session,
  usage: ContextUsageProps
): Promise<void> {
  await client.notify('session/update', {
    sessionId: session.sessionId,
    update: {
      sessionUpdate: 'usage_update',
      used: usage.input + usage.output,
      size: session.agent.model.contextWindow,
    },
  });
}

const PERMISSION_KINDS: Record<ToolSelectionOption, PermissionOptionKind> = {
  [ToolSelectionOption.ALLOW]: 'allow_once',
  [ToolSelectionOption.ALWAYS_ALLOW]: 'allow_always',
  [ToolSelectionOption.DENY]: 'reject_once',
};

export function toPermissionOption(
  option: InputOption<ToolSelectionOption>
): PermissionOption {
  return {
    optionId: option.value,
    name: option.label,
    kind: PERMISSION_KINDS[option.value],
  };
}

/** A queued call (the first message, sent before approval) is `pending`; once
 *  running it is `in_progress`, and a completed message settles the call. */
function toolCallStatus(
  message: ToolCallMessage,
  announced: boolean
): ToolCallStatus {
  if (message.loading === true) return announced ? 'in_progress' : 'pending';
  return message.failure ? 'failed' : 'completed';
}

/** The tool's definition from the built-in registry, when the call belongs to
 *  one; anything else falls back to its internal name and the `other` kind. */
function toolDefinition(internalName: string): Optional<SomeTool> {
  return optional(
    toolRegistry.find(tool => tool.internalName === internalName)
  );
}

/** Text content first, then one `diff` block per diff part that knows the
 *  changed contents. Terminal content is never sent: shell output stays text. */
function toolCallContent(message: ToolCallMessage): ToolCallContent[] {
  const content: ToolCallContent[] = [
    {
      type: 'content',
      content: { type: 'text', text: message.content },
    },
  ];
  for (const part of message.parts ?? []) {
    if (part.type !== MessagePartType.DIFF || part.newText === undefined) {
      continue;
    }
    content.push({
      type: 'diff',
      path: part.path,
      // ACP renders a diff without `oldText` as a new file.
      ...(isNonEmptyString(part.oldText) ? { oldText: part.oldText } : {}),
      newText: part.newText,
    });
  }
  return content;
}

/** Built-in tools whose input names the file they touch: `create_file` uses
 *  `path`, the others `filePath`; `read_file` may select a starting line. */
const PATH_INPUT_TOOLS: ReadonlySet<string> = new Set([
  'create_file',
  'replace_in_file',
  'read_file',
  'find_in_file',
]);

function toolLocations(message: ToolCallMessage): ToolCallLocation[] {
  const { input } = message;
  if (!PATH_INPUT_TOOLS.has(message.toolCallId) || !isRecord(input)) return [];

  const path =
    nonEmptyStringAt(input, 'filePath') ?? nonEmptyStringAt(input, 'path');
  if (path === undefined) return [];

  const line = lineNumberFromSelection(input['selection']);
  return [{ path, ...(line === undefined ? {} : { line }) }];
}

function nonEmptyStringAt(
  record: Record<string, unknown>,
  key: string
): string | undefined {
  const value = record[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** The 1-based line a `read_file` selection starts at, when given. */
function lineNumberFromSelection(selection: unknown): number | undefined {
  if (!isRecord(selection)) return undefined;
  const line = selection['fromLineNumber'];
  return typeof line === 'number' ? line : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A failure GENERIC message surfaces as an error notice; everything else —
 *  interruptions, compaction end, load notices — as info. */
export function noticeSeverity(message: GenericMessage): NoticeSeverity {
  return message.failure ? 'error' : 'info';
}

/** Sends a GENERIC message as a live `notice`; only called for clients that
 *  advertised `session.notices`. */
export async function notifyNotice(
  client: AgentContext,
  session: Session,
  message: GenericMessage
): Promise<void> {
  await client.notify('session/update', {
    sessionId: session.sessionId,
    update: {
      sessionUpdate: 'notice',
      severity: noticeSeverity(message),
      title: message.content,
    },
  });
}

export async function notifyCompactionUpdate(
  client: AgentContext,
  session: Session,
  props: { compactionId: string; status: CompactionStatus; error?: string }
): Promise<void> {
  const { compactionId, status, error } = props;
  await client.notify('session/update', {
    sessionId: session.sessionId,
    update: {
      sessionUpdate: 'compaction_update',
      compactionId,
      status,
      ...(error === undefined ? {} : { error }),
    },
  });
}

/** Just the surface of `AgentBase` the compaction forwarder needs. */
interface StatusReportingAgent {
  readonly sessionId: string;
  readonly status: BitSet<StatusFlag>;
}

/** What the compaction forwarder needs to deliver `compaction_update`s. */
export interface CompactionForwardState {
  client: AgentContext;
  session: Session;
  track: (notification: Promise<void>) => void;
  /** Agent-owned id of the compaction this turn reports; unique within the
   *  session. */
  compactionId: string;
  /** Reports whether the turn was aborted, which marks a stopped compaction
   *  as `cancelled` instead of `completed`. */
  isCancelled: () => boolean;
}

/** Maps the agent's compaction status flags onto `compaction_update`s for a
 *  client that advertised `session.compaction`: the COMPACTING_CONTEXT bit
 *  opens the compaction, the COMPACTING_CONTEXT_FAILED bit fails it, and the
 *  bit being cleared again completes it (or cancels it when the turn was
 *  aborted mid-compaction). Returns the detach function. */
export function forwardCompactionStatus(
  agent: StatusReportingAgent,
  state: CompactionForwardState
): () => void {
  const { client, compactionId, isCancelled, session, track } = state;
  let compacting = false;
  return agent.status.onFlagChange(flags => {
    if ((flags & StatusFlag.COMPACTING_CONTEXT_FAILED) !== 0) {
      compacting = false;
      track(
        notifyCompactionUpdate(client, session, {
          compactionId,
          status: 'failed',
          error: 'Context compaction failed',
        })
      );
      return;
    }
    if ((flags & StatusFlag.COMPACTING_CONTEXT) !== 0) {
      compacting = true;
      track(
        notifyCompactionUpdate(client, session, {
          compactionId,
          status: 'in_progress',
        })
      );
      return;
    }
    if (!compacting) return;
    compacting = false;
    track(
      notifyCompactionUpdate(client, session, {
        compactionId,
        status: isCancelled() ? 'cancelled' : 'completed',
      })
    );
  });
}

import type { ToolKind } from '@agentclientprotocol/sdk';
import type {
  PermissionOption,
  PermissionOptionKind,
} from '@agentclientprotocol/sdk/experimental/v2';
import type { AcpStopReason } from './types';
import {
  type AgentBase,
  AgentEvents,
  type AgentInstance,
  type ContextUsageProps,
  type InputOption,
  type InternalToolName,
  type Logger,
  type SomeTool,
  StatusFlag,
  ToolSelectionOption,
  toolRegistry,
  type StreamMessageDelta,
  type SessionId,
} from '@eccentric-agent/core';
import {
  type AssistantMessage,
  type BitSet,
  type DeferredTask,
  DeferredTaskStatus,
  type DeferredTaskMessage,
  type GenericMessage,
  type Message,
  MessageType,
  type Optional,
  type ToolCallMessage,
  optional,
} from '@eccentric-agent/utils';
import { isNonEmptyString } from '@vxti/typed';

/** The lifecycle snapshot a turn reports, version-neutrally: v2 renders it as
 *  the `state_update` variants, a version without lifecycle snapshots ignores
 *  it. */
export interface SessionStateSnapshot {
  state: 'running' | 'requires_action' | 'idle';
  /** Why the foreground work ended; only the idle snapshot carries it. */
  stopReason?: AcpStopReason;
  /** The turn failure behind an `error` stop reason, as a plain JSON-RPC
   *  error object. */
  error?: { code: number; message: string };
}

/** A child session's lifecycle mirror on its parent, version-neutrally. */
export interface SubagentAnnouncement {
  sessionId: SessionId;
  title: string;
  description: string;
  state: SessionStateSnapshot;
}

/** The delegation-link tool call's presentation state, version-neutrally: the
 *  delegating call carries one child reference per announced child and
 *  completes once every child has. */
export interface DelegateToolCall {
  toolCallId: string;
  childSessionIds: string[];
  /** Whether the call's identity was already announced. */
  announced: boolean;
  /** Whether every announced child has settled. */
  settled: boolean;
}

/** A compaction's report, version-neutrally. */
export interface CompactionReport {
  compactionId: string;
  status: 'in_progress' | 'completed' | 'failed' | 'cancelled';
  error?: string;
}

/** A plan board entry, version-neutrally; the mapped statuses are the ones
 *  every version's plan entry status accepts. */
export interface PlanEntrySnapshot {
  content: string;
  priority: 'medium';
  status: 'pending' | 'in_progress' | 'completed';
}

/** The session the neutral update stream addresses. The turn's own session
 *  passes in full; a child session — which lives inside core's sub-agent and
 *  has no `Session` object — is addressed by id and borrows the owning
 *  turn's logger. Only `notifyUsage` needs the agent (the context-window
 *  size), and only the turn's own session reports usage, so it takes the
 *  full `AgentInstance` pair. */
export interface UpdateSession {
  readonly id: SessionId;
  readonly logger: Logger;
}

/** The update surface a turn emits through, version-neutrally: the neutral
 *  routing maps agent traffic onto these semantic events, and each protocol
 *  version's sink renders them as its own wire updates. */
export interface UpdateSink {
  notifyState(
    sessionId: SessionId,
    snapshot: SessionStateSnapshot
  ): Promise<void>;
  /** Reports the inserted user message; text beyond one notification's
   *  length continues as chunks under the same message id. */
  notifyUserMessage(
    sessionId: SessionId,
    messageId: string,
    text: string
  ): Promise<void>;
  notifyAgentChunk(
    sessionId: SessionId,
    messageId: string,
    text: string
  ): Promise<void>;
  notifyThoughtChunk(
    sessionId: SessionId,
    messageId: string,
    text: string
  ): Promise<void>;
  notifyToolCall(
    sessionId: SessionId,
    message: ToolCallMessage,
    announced: boolean
  ): Promise<void>;
  notifyNotice(sessionId: SessionId, message: GenericMessage): Promise<void>;
  notifyPlan(
    sessionId: SessionId,
    planId: string,
    entries: PlanEntrySnapshot[]
  ): Promise<void>;
  notifyPlanRemoved(sessionId: SessionId, planId: string): Promise<void>;
  notifyUsage(instance: AgentInstance, usage: ContextUsageProps): Promise<void>;
  notifyCompaction(
    sessionId: SessionId,
    report: CompactionReport
  ): Promise<void>;
  /** Mirrors a child session's lifecycle snapshot on its parent. */
  notifySubagentState(
    sessionId: SessionId,
    announcement: SubagentAnnouncement
  ): Promise<void>;
  /** Reports the delegating tool call that presents announced children. */
  notifyDelegateToolCall(
    sessionId: SessionId,
    call: DelegateToolCall
  ): Promise<void>;
}

/** Everything the message routing needs to map agent messages onto updates.
 *  The `track` call and the sink come from the owning turn; `session` is a
 *  bare `UpdateSession` so the same routing serves a child session's
 *  emission. */
export interface ForwardMessageState {
  sink: UpdateSink;
  track: (notification: Promise<void>) => void;
  session: UpdateSession;
  forwarded: Map<string, number>;
  announcedToolCalls: Set<string>;
  /** Plan boards reported but not yet settled: a plan update replaces the
   *  whole board under its id, so only a removal takes a board away — the
   *  owning turn sweeps this on termination. */
  openPlans: Set<string>;
}

export function forwardMessage(
  message: Message,
  state: ForwardMessageState
): void {
  const { announcedToolCalls, forwarded, session, sink, track } = state;
  if (message.type === MessageType.TOOL_CALL) {
    const announced = announcedToolCalls.has(message.id);
    announcedToolCalls.add(message.id);
    track(sink.notifyToolCall(session.id, message, announced));
    return;
  }
  if (message.type === MessageType.DEFERRED_TASK) {
    forwardPlan(message, state);
    return;
  }
  if (!isForwardableMessage(message)) return;

  // ASSISTANT deltas repeat the full accumulated content under one id, so
  // only the unseen suffix is forwarded; a GENERIC notice arrives complete
  // and the same logic forwards it exactly once per id.
  const delta = takeUnseenSuffix(forwarded, message.id, message.content);
  if (delta.length === 0) return;

  if (message.type === MessageType.GENERIC) {
    track(sink.notifyNotice(session.id, message));
    return;
  }
  track(sink.notifyAgentChunk(session.id, message.id, delta));
}

/** The unseen suffix of an accumulated content block under `id`, advancing
 *  the map. Entries are simply left behind once their block ends (bounded by
 *  the number of blocks per session), so interleaved blocks never duplicate
 *  each other's content. */
export function takeUnseenSuffix(
  forwarded: Map<string, number>,
  id: string,
  content: string
): string {
  const forwardedLength = forwarded.get(id) ?? 0;
  const delta = content.slice(forwardedLength);
  if (delta.length > 0) forwarded.set(id, forwardedLength + delta.length);
  return delta;
}

function isForwardableMessage(
  message: Message
): message is AssistantMessage | GenericMessage {
  return (
    message.type === MessageType.ASSISTANT ||
    message.type === MessageType.GENERIC
  );
}

/** Maps a `delegate_task` batch's DEFERRED_TASK record onto plan updates.
 *  Deferred tasks carry no priority, so every entry is `medium`; plan
 *  statuses have no failure state, so a failed task settles as `completed`
 *  and carries its report in the content instead. Each record is a full
 *  snapshot, so every update replaces the whole plan with that record's id:
 *  core keys every snapshot of a delegate batch under the execution's
 *  channel id (`delegate-task.ts` mints `${channel.channelId}-deferred` once
 *  per batch), so one board keeps one planId for its lifetime. When every
 *  task has settled the batch is over and the board goes away with a
 *  removal; a batch the turn terminates early is swept by `removeOpenPlans`. */
function forwardPlan(
  message: DeferredTaskMessage,
  state: ForwardMessageState
): void {
  const { openPlans, session, sink, track } = state;

  const entries = planEntries(message.deferredTasks);
  if (entries.length === 0) return;
  openPlans.add(message.id);
  track(sink.notifyPlan(session.id, message.id, entries));
  if (entries.every(entry => entry.status === 'completed')) {
    openPlans.delete(message.id);
    track(sink.notifyPlanRemoved(session.id, message.id));
  }
}

/** Removes every plan board the turn leaves open at its end — a batch whose
 *  settled snapshot never arrived, because the turn was cancelled or failed.
 *  Returns the removal notifications for the caller to track. */
export function removeOpenPlans(state: ForwardMessageState): Promise<void>[] {
  const removals = [...state.openPlans].map(planId =>
    state.sink.notifyPlanRemoved(state.session.id, planId)
  );
  state.openPlans.clear();
  return removals;
}

function planEntries(tasks: Record<string, DeferredTask>): PlanEntrySnapshot[] {
  return Object.values(tasks).map(task => ({
    content: planEntryContent(task),
    priority: 'medium',
    status: planEntryStatus(task.status),
  }));
}

function planEntryStatus(
  status: DeferredTaskStatus
): PlanEntrySnapshot['status'] {
  switch (status) {
    case DeferredTaskStatus.PENDING:
      return 'pending';
    case DeferredTaskStatus.RUNNING:
      return 'in_progress';
    case DeferredTaskStatus.FAILED:
    case DeferredTaskStatus.SUCCEEDED:
      return 'completed';
  }
}

function planEntryContent(task: DeferredTask): string {
  return task.status === DeferredTaskStatus.FAILED &&
    isNonEmptyString(task.report)
    ? `${task.goal} — ${task.report}`
    : task.goal;
}

/** The longest user-message text one notification carries; a longer prompt
 *  continues as chunks (which append under the same `messageId`), so no
 *  single session/update has to carry the whole message. */
export const MAX_USER_MESSAGE_NOTIFICATION_LENGTH = 4_096;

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
export function toolCallStatus(
  message: ToolCallMessage,
  announced: boolean
): 'pending' | 'in_progress' | 'completed' | 'failed' {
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

/** The identity fields of a first-seen tool call: the display name and kind
 *  come from the tool's registry definition, falling back to the internal
 *  name and the `other` kind. */
export function toToolCallIdentity(message: ToolCallMessage): {
  name: string;
  kind: ToolKind;
  title: string;
} {
  const tool = toolDefinition(message.toolCallId);
  if (!tool.hasValue()) {
    return { name: message.toolCallId, kind: 'other', title: message.content };
  }
  return {
    name: tool.value().name,
    kind: tool.value().acpKind ?? 'other',
    title: message.content,
  };
}

/** Built-in tools whose input names the file they touch: `create_file` uses
 *  `path`, the others `filePath`; `read_file` may select a starting line. */
const PATH_INPUT_TOOLS: ReadonlySet<string> = new Set<InternalToolName>([
  'create_file',
  'replace_in_file',
  'read_file',
  'find_in_file',
]);

/** The file locations a tool call's input names, when it names any. */
export function toolLocations(
  message: ToolCallMessage
): Array<{ path: string; line?: number }> {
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
export function noticeSeverity(message: GenericMessage): 'info' | 'error' {
  return message.failure ? 'error' : 'info';
}

/** What the reasoning forwarder needs to deliver thought chunks. */
export interface ReasoningForwardState {
  sink: UpdateSink;
  session: UpdateSession;
  /** Signals that the agent produced reasoning, so a turn-scoped subscriber
   *  can lead its lifecycle snapshot before the first thought chunk. */
  onActivity?: () => void;
}

/** Maps the agent's `REASONING_DELTA` stream onto thought chunk updates.
 *  ACP has no capability for thought chunks, so they are always sent — a
 *  client that renders them poorly owns that rendering. Core carries the
 *  accumulated reasoning text under a stable per-block id (the MESSAGE
 *  pattern), so the same per-id suffix-diff forwards only the unseen suffix.
 *  Core emits no reasoning-end event, so a block's tracking is reset when the
 *  next block id appears: reasoning blocks are strictly sequential, and ids
 *  never repeat, so the stale entry could never be needed again. Returns the
 *  detach function. */
export function forwardReasoning(
  agent: AgentBase,
  state: ReasoningForwardState
): () => void {
  const { onActivity, session, sink } = state;
  const forwarded = new Map<string, number>();
  const onReasoningDelta = (delta: StreamMessageDelta): void => {
    const text = takeUnseenSuffix(forwarded, delta.id, delta.content);
    if (text.length === 0) return;
    onActivity?.();
    sink
      .notifyThoughtChunk(session.id, delta.id, text)
      .catch(error =>
        session.logger.log(
          'failed to deliver session/update to client',
          'error',
          error
        )
      );
  };
  agent.on(AgentEvents.REASONING_DELTA, onReasoningDelta);
  return () => agent.off(AgentEvents.REASONING_DELTA, onReasoningDelta);
}

/** Just the surface of `AgentBase` the compaction forwarder needs. */
interface StatusReportingAgent {
  readonly sessionId: SessionId;
  readonly status: BitSet<StatusFlag>;
}

/** What the compaction forwarder needs to deliver compaction updates. */
export interface CompactionForwardState {
  sink: UpdateSink;
  session: UpdateSession;
  track: (notification: Promise<void>) => void;
  /** Agent-owned id of the compaction this turn reports; unique within the
   *  session. */
  compactionId: string;
  /** Reports whether the turn was aborted, which marks a stopped compaction
   *  as `cancelled` instead of `completed`. */
  isCancelled: () => boolean;
  /** Signals that a compaction update is about to go out, so a turn-scoped
   *  subscriber can lead its lifecycle snapshot before it. */
  onActivity?: () => void;
}

/** Maps the agent's compaction status flags onto compaction updates: the
 *  COMPACTING_CONTEXT bit opens the compaction, the
 *  COMPACTING_CONTEXT_FAILED bit fails it, and the bit being cleared again
 *  completes it (or cancels it when the turn was aborted mid-compaction).
 *  Returns the detach function. */
export function forwardCompactionStatus(
  agent: StatusReportingAgent,
  state: CompactionForwardState
): () => void {
  const { compactionId, isCancelled, onActivity, session, sink, track } = state;
  let compacting = false;
  return agent.status.onFlagChange(flags => {
    if ((flags & StatusFlag.COMPACTING_CONTEXT_FAILED) !== 0) {
      compacting = false;
      onActivity?.();
      track(
        sink.notifyCompaction(session.id, {
          compactionId,
          status: 'failed',
          error: 'Context compaction failed',
        })
      );
      return;
    }
    if ((flags & StatusFlag.COMPACTING_CONTEXT) !== 0) {
      compacting = true;
      onActivity?.();
      track(
        sink.notifyCompaction(session.id, {
          compactionId,
          status: 'in_progress',
        })
      );
      return;
    }
    if (!compacting) return;
    compacting = false;
    onActivity?.();
    track(
      sink.notifyCompaction(session.id, {
        compactionId,
        status: isCancelled() ? 'cancelled' : 'completed',
      })
    );
  });
}

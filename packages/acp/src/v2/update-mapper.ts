import type {
  AgentContext,
  CompactionStatus,
  DiffChange,
  SessionUpdate,
  StateUpdate,
  ToolCallContent,
} from '@agentclientprotocol/sdk/experimental/v2';
import {
  delegateTask,
  type ContextUsageProps,
  type Session,
  type SessionRef,
} from '@eccentric-agent/core';
import {
  MessagePartType,
  type GenericMessage,
  type ToolCallMessage,
} from '@eccentric-agent/utils';
import { isNonEmptyArray, isNonEmptyString, isNotNil } from '@vxti/typed';
import {
  MAX_USER_MESSAGE_NOTIFICATION_LENGTH,
  type CompactionReport,
  type DelegateToolCall,
  noticeSeverity,
  type PlanEntrySnapshot,
  type SessionStateSnapshot,
  type SubagentAnnouncement,
  toolCallStatus,
  toolLocations,
  toToolCallIdentity,
  type UpdateSink,
} from '../common/update-sink';
import { logSession } from '../logger';

/** Maps core's per-call tool messages onto the v2 tool-call lifecycle. v2 has
 *  no `tool_call` announce variant: every message is a `tool_call_update`
 *  upsert. The first message announces the call as `pending` (queued, before
 *  approval) with the tool's display name, kind, title, file locations and
 *  raw arguments; a later loading message reports `in_progress`, and
 *  completion carries the tool's output as text content, raw output and diff
 *  blocks. */
export async function notifyToolCall(
  client: AgentContext,
  session: SessionRef,
  message: ToolCallMessage,
  announced: boolean
): Promise<void> {
  const status = toolCallStatus(message, announced);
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
        sessionUpdate: 'tool_call_update',
        toolCallId: message.id,
        ...toToolCallIdentity(message),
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

/** Text content first, then one `diff` block carrying every diff part that
 *  knows the changed contents as structured changes: `oldText` absent means
 *  `add`, otherwise `modify` (no part ever deletes or moves a file). Terminal
 *  content is never sent: shell output stays text. The renderable `patch` is
 *  omitted — core's edit tools report the changed contents (`oldText` /
 *  `newText`), not a git patch, and synthesizing hunks with correct line
 *  numbers is not cheap; clients MUST handle a patchless diff. */
function toolCallContent(message: ToolCallMessage): ToolCallContent[] {
  const content: ToolCallContent[] = [
    {
      type: 'content',
      content: { type: 'text', text: message.content },
    },
  ];
  const changes = (message.parts ?? []).flatMap((part): DiffChange[] => {
    if (part.type !== MessagePartType.DIFF || part.newText === undefined) {
      return [];
    }
    // A diff without `oldText` adds the file; otherwise it modifies it.
    return [
      isNonEmptyString(part.oldText)
        ? { operation: 'modify', path: part.path }
        : { operation: 'add', path: part.path },
    ];
  });
  if (isNonEmptyArray(changes)) {
    content.push({ type: 'diff', changes });
  }
  return content;
}

/** Sends the session lifecycle snapshot — `running` when foreground work
 *  starts, `idle` with a `stopReason` when it ends. */
export async function notifyStateUpdate(
  client: AgentContext,
  session: SessionRef,
  state: StateUpdate
): Promise<void> {
  // The cast is a boundary cast: the SDK's unknown-variant arms make a
  // union-typed snapshot unassignable to the `state_update` arm, though every
  // snapshot this agent builds is a known variant.
  const update = { ...state, sessionUpdate: 'state_update' } as SessionUpdate;
  await client.notify('session/update', {
    sessionId: session.sessionId,
    update,
  });
}

/** The v2 sink: renders the neutral update events as v2 `session/update`
 *  notifications on the connection's client context. */
export class V2UpdateSink implements UpdateSink {
  constructor(private readonly client: AgentContext) {}

  public notifyState(
    session: SessionRef,
    snapshot: SessionStateSnapshot
  ): Promise<void> {
    return notifyStateUpdate(this.client, session, toStateUpdate(snapshot));
  }

  public async notifyUserMessage(
    session: SessionRef,
    messageId: string,
    text: string
  ): Promise<void> {
    const head = text.slice(0, MAX_USER_MESSAGE_NOTIFICATION_LENGTH);
    await this.send(session, {
      sessionUpdate: 'user_message',
      messageId,
      ...(isNonEmptyString(head)
        ? { content: [{ type: 'text', text: head }] }
        : {}),
    });
    for (
      let start = MAX_USER_MESSAGE_NOTIFICATION_LENGTH;
      start < text.length;
      start += MAX_USER_MESSAGE_NOTIFICATION_LENGTH
    ) {
      await this.send(session, {
        sessionUpdate: 'user_message_chunk',
        messageId,
        content: {
          type: 'text',
          text: text.slice(start, start + MAX_USER_MESSAGE_NOTIFICATION_LENGTH),
        },
      });
    }
  }

  public notifyAgentChunk(
    session: SessionRef,
    messageId: string,
    text: string
  ): Promise<void> {
    return this.send(session, {
      sessionUpdate: 'agent_message_chunk',
      messageId,
      content: { type: 'text', text },
    });
  }

  public notifyThoughtChunk(
    session: SessionRef,
    messageId: string,
    text: string
  ): Promise<void> {
    return this.send(session, {
      sessionUpdate: 'agent_thought_chunk',
      messageId,
      content: { type: 'text', text },
    });
  }

  public notifyToolCall(
    session: SessionRef,
    message: ToolCallMessage,
    announced: boolean
  ): Promise<void> {
    return notifyToolCall(this.client, session, message, announced);
  }

  public notifyNotice(
    session: SessionRef,
    message: GenericMessage
  ): Promise<void> {
    return this.send(session, {
      sessionUpdate: 'notice',
      severity: noticeSeverity(message),
      title: message.content,
    });
  }

  public notifyPlan(
    session: SessionRef,
    planId: string,
    entries: PlanEntrySnapshot[]
  ): Promise<void> {
    return this.send(session, {
      sessionUpdate: 'plan_update',
      plan: { type: 'items', planId, entries },
    });
  }

  public notifyPlanRemoved(session: SessionRef, planId: string): Promise<void> {
    return this.send(session, { sessionUpdate: 'plan_removed', planId });
  }

  public notifyUsage(
    session: Session,
    usage: ContextUsageProps
  ): Promise<void> {
    return this.send(session, {
      sessionUpdate: 'usage_update',
      used: usage.input + usage.output,
      size: session.agent.model.contextWindow,
    });
  }

  public notifyCompaction(
    session: SessionRef,
    report: CompactionReport
  ): Promise<void> {
    return this.send(session, {
      sessionUpdate: 'compaction_update',
      compactionId: report.compactionId,
      status: report.status as CompactionStatus,
      ...(report.error === undefined ? {} : { error: report.error }),
    });
  }

  public notifySubagentState(
    session: SessionRef,
    announcement: SubagentAnnouncement
  ): Promise<void> {
    return this.send(session, {
      sessionUpdate: 'subagent_update',
      sessionId: announcement.sessionId,
      title: announcement.title,
      description: announcement.description,
      state: toStateUpdate(announcement.state),
    });
  }

  public notifyDelegateToolCall(
    session: SessionRef,
    call: DelegateToolCall
  ): Promise<void> {
    const content: ToolCallContent[] = call.childSessionIds.map(sessionId => ({
      type: 'session',
      sessionId,
    }));
    return this.send(session, {
      sessionUpdate: 'tool_call_update',
      toolCallId: call.toolCallId,
      ...(call.announced
        ? {}
        : {
            name: delegateTask.name,
            kind: delegateTask.acpKind ?? 'other',
            title: delegateTask.name,
          }),
      status: call.announced
        ? call.settled
          ? 'completed'
          : 'in_progress'
        : 'in_progress',
      content,
    });
  }

  private send(session: SessionRef, update: SessionUpdate): Promise<void> {
    return this.client.notify('session/update', {
      sessionId: session.sessionId,
      update,
    });
  }
}

/** Renders a neutral lifecycle snapshot as the v2 state update the SDK's
 *  unions expect. The cast is a boundary cast: the SDK's unknown-variant arms
 *  and its literal unions reject a string enum's members, though every value
 *  this agent builds is a known variant. */
function toStateUpdate(snapshot: SessionStateSnapshot): StateUpdate {
  return { ...snapshot } as StateUpdate;
}

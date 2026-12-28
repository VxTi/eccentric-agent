import {
  delegateTask,
  type ContextUsageProps,
  type AgentInstance,
  type SessionId,
  Logger,
} from '@eccentric-agent/core';
import {
  MessagePartType,
  type GenericMessage,
  type ToolCallMessage,
} from '@eccentric-agent/utils';
import { isNonEmptyArray, isNonEmptyString, isNotNil } from '@vxti/typed';
import type { v2 } from '../acp';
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

/** The v2 sink: renders the neutral update events as v2 `session/update`
 *  notifications on the connection's client context. */
export class V2UpdateSink implements UpdateSink {
  constructor(private readonly client: v2.AgentContext) {}

  public notifyState(
    sessionId: SessionId,
    snapshot: SessionStateSnapshot
  ): Promise<void> {
    // The spread is load-bearing: the snapshot type does not assign to the
    // `state_update` arm by name, but the spread literal satisfies the SDK's
    // open arm through its index signature.
    return this.send(sessionId, {
      ...toStateUpdate(snapshot),
      sessionUpdate: 'state_update',
    });
  }

  public async notifyUserMessage(
    sessionId: SessionId,
    messageId: string,
    text: string
  ): Promise<void> {
    const head = text.slice(0, MAX_USER_MESSAGE_NOTIFICATION_LENGTH);
    await this.send(sessionId, {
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
      await this.send(sessionId, {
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
    sessionId: SessionId,
    messageId: string,
    text: string
  ): Promise<void> {
    return this.send(sessionId, {
      sessionUpdate: 'agent_message_chunk',
      messageId,
      content: { type: 'text', text },
    });
  }

  public notifyThoughtChunk(
    sessionId: SessionId,
    messageId: string,
    text: string
  ): Promise<void> {
    return this.send(sessionId, {
      sessionUpdate: 'agent_thought_chunk',
      messageId,
      content: { type: 'text', text },
    });
  }

  /** Maps core's per-call tool messages onto the v2 tool-call lifecycle. v2
   *  has no `tool_call` announce variant: every message is a
   *  `tool_call_update` upsert. The first message announces the call as
   *  `pending` (queued, before approval) with the tool's display name, kind,
   *  title, file locations and raw arguments; a later loading message reports
   *  `in_progress`, and completion carries the tool's output as text content,
   *  raw output and diff blocks. */
  public async notifyToolCall(
    sessionId: SessionId,
    message: ToolCallMessage,
    announced: boolean
  ): Promise<void> {
    const status = toolCallStatus(message, announced);
    const locations = toolLocations(message);
    const update: v2.SessionUpdate = announced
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
    Logger.fromSession(sessionId).log(
      'session/update',
      'toolCallId',
      message.id,
      'status',
      status
    );
    await this.send(sessionId, update);
  }

  public notifyNotice(
    sessionId: SessionId,
    message: GenericMessage
  ): Promise<void> {
    return this.send(sessionId, {
      sessionUpdate: 'notice',
      severity: noticeSeverity(message),
      title: message.content,
    });
  }

  public notifyPlan(
    sessionId: SessionId,
    planId: string,
    entries: PlanEntrySnapshot[]
  ): Promise<void> {
    return this.send(sessionId, {
      sessionUpdate: 'plan_update',
      plan: { type: 'items', planId, entries },
    });
  }

  public notifyUsage(
    instance: AgentInstance,
    usage: ContextUsageProps
  ): Promise<void> {
    return this.send(instance.session.id, {
      sessionUpdate: 'usage_update',
      used: (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0),
      size: instance.agent.model.contextWindow,
    });
  }

  public notifyPlanRemoved(
    sessionId: SessionId,
    planId: string
  ): Promise<void> {
    return this.send(sessionId, { sessionUpdate: 'plan_removed', planId });
  }

  public notifyCompaction(
    sessionId: SessionId,
    report: CompactionReport
  ): Promise<void> {
    return this.send(sessionId, {
      sessionUpdate: 'compaction_update',
      compactionId: report.compactionId,
      status: report.status,
      ...(report.error === undefined ? {} : { error: report.error }),
    });
  }

  public notifySubagentState(
    sessionId: SessionId,
    announcement: SubagentAnnouncement
  ): Promise<void> {
    return this.send(sessionId, {
      sessionUpdate: 'subagent_update',
      sessionId: announcement.sessionId,
      title: announcement.title,
      description: announcement.description,
      state: toStateUpdate(announcement.state),
    });
  }

  public notifyDelegateToolCall(
    sessionId: SessionId,
    call: DelegateToolCall
  ): Promise<void> {
    const content: v2.ToolCallContent[] = call.childSessionIds.map(
      sessionId => ({
        type: 'session',
        sessionId,
      })
    );

    const common = {
      sessionUpdate: 'tool_call_update',
      toolCallId: call.toolCallId,
      content,
    } as const satisfies Partial<v2.SessionUpdate>;

    if (!call.announced) {
      return this.send(sessionId, {
        name: delegateTask.name,
        kind: delegateTask.acpKind ?? 'other',
        title: delegateTask.name,
        status: 'in_progress',
        ...common,
      });
    }
    return this.send(sessionId, {
      status: call.settled ? 'completed' : 'in_progress',
      ...common,
    });
  }

  private send(sessionId: SessionId, update: v2.SessionUpdate): Promise<void> {
    return this.client.notify('session/update', { sessionId, update });
  }
}

/** Text content first, then one `diff` block carrying every diff part that
 *  knows the changed contents as structured changes: `oldText` absent means
 *  `add`, otherwise `modify` (no part ever deletes or moves a file). Terminal
 *  content is never sent: shell output stays text. The renderable `patch` is
 *  omitted — core's edit tools report the changed contents (`oldText` /
 *  `newText`), not a git patch, and synthesizing hunks with correct line
 *  numbers is not cheap; clients MUST handle a patchless diff. */
function toolCallContent(message: ToolCallMessage): v2.ToolCallContent[] {
  const content: v2.ToolCallContent[] = [
    {
      type: 'content',
      content: { type: 'text', text: message.content },
    },
  ];
  const changes = (message.parts ?? []).flatMap((part): v2.DiffChange[] => {
    if (part.type !== MessagePartType.DIFF || part.newText === undefined) {
      return [];
    }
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

/** Renders a neutral lifecycle snapshot as the v2 state update the SDK's
 *  unions expect. */
function toStateUpdate(snapshot: SessionStateSnapshot): v2.StateUpdate {
  return { ...snapshot } as v2.StateUpdate;
}

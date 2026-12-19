import type {
  AgentContext,
  ClientCapabilities,
  SessionConfigOption,
  SessionUpdate,
  SetSessionConfigOptionRequest,
  StateUpdate,
  ToolCallContent,
  ToolCallUpdate,
  ToolKind,
} from '@agentclientprotocol/sdk';
import { RequestError } from '@agentclientprotocol/sdk';
import {
  delegateTask,
  type ContextUsageProps,
  type Session,
  type SessionRef,
  type ToolSelectionOption,
  type UserInputRequest,
} from '@eccentric-agent/core';
import {
  MessagePartType,
  type GenericMessage,
  type Optional,
  optional,
  type ToolCallMessage,
} from '@eccentric-agent/utils';
import { isNonEmptyArray, isNonEmptyString, isNotNil } from '@vxti/typed';
import {
  ConfigOptionId,
  type ConfigOption,
  type SetConfigOptionRequest,
} from '../common/config-options';
import { type PermissionPayloadBuilder } from '../common/input-requests';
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

/** The `off`/`on` value ids of the select fallback a boolean config option
 *  maps to for v1 clients without the boolean capability. */
const AUTO_APPROVE_OFF = 'off';
const AUTO_APPROVE_ON = 'on';

/** Whether the client advertised the v1 `subagents` capability: only then are
 *  child sessions announced, referenced from tool calls, and addressed by
 *  input requests. */
export function hasSubagentCapability(
  capabilities: ClientCapabilities | undefined
): boolean {
  return isNotNil(capabilities?.subagents);
}

/** The v1 capability gates a sink renders updates behind, resolved once per
 *  connection from the client's `initialize` declaration. v2 made all of
 *  these baseline; v1 clients must never receive an update for a capability
 *  they did not advertise. */
interface V1CapabilityGates {
  notices: boolean;
  compaction: boolean;
  plan: boolean;
  subagents: boolean;
}

function toCapabilityGates(
  capabilities: ClientCapabilities | undefined
): V1CapabilityGates {
  return {
    notices: isNotNil(capabilities?.session?.notices),
    compaction: isNotNil(capabilities?.session?.compaction),
    plan: isNotNil(capabilities?.plan),
    subagents: hasSubagentCapability(capabilities),
  };
}

/** The identity a tool call was announced under, threaded into the v1
 *  permission payload: the payload must carry the full `ToolCallUpdate`,
 *  including on `requires_action`-led turns whose call has not been announced
 *  yet — for those the request's own title is all the identity there is. */
interface AnnouncedToolCall {
  name: string;
  kind: string;
  title: string;
  locations?: Array<{ path: string; line?: number }>;
  rawInput?: unknown;
}

/** The v1 sink: renders the neutral update events as v1 `session/update`
 *  notifications on the connection's client context. v1 keeps the `tool_call`
 *  announce variant next to `tool_call_update` patches, emits flat per-file
 *  `Diff` blocks, and gates the non-baseline updates on the client's
 *  capabilities; the v2-only updates are unreachable by construction. */
export class V1UpdateSink implements UpdateSink {
  private readonly gates: V1CapabilityGates;
  /** The calls this connection announced, keyed by tool-call id: the v1
   *  permission payload threads the announced identity from here. */
  private readonly announcedCalls = new Map<string, AnnouncedToolCall>();

  constructor(
    private readonly client: AgentContext,
    capabilities: ClientCapabilities | undefined
  ) {
    this.gates = toCapabilityGates(capabilities);
  }

  /** The announced identity of a tool call, when this connection announced
   *  one; the permission payload falls back to the request's own title for a
   *  call whose announce has not gone out yet. */
  public announcedToolCallOf(
    toolCallId: string | undefined
  ): Optional<AnnouncedToolCall> {
    return optional(
      toolCallId === undefined ? undefined : this.announcedCalls.get(toolCallId)
    );
  }

  public notifyState(): Promise<void> {
    // v1 has no lifecycle snapshots: the prompt request itself resolves with
    // the turn's stop reason.
    return Promise.resolve();
  }

  public async notifyUserMessage(
    session: SessionRef,
    messageId: string,
    text: string
  ): Promise<void> {
    // v1 has no whole-message user echo, only chunks: the head rides the
    // first chunk and a longer prompt continues under the same message id.
    await this.send(session, {
      sessionUpdate: 'user_message_chunk',
      messageId,
      content: {
        type: 'text',
        text: text.slice(0, MAX_USER_MESSAGE_NOTIFICATION_LENGTH),
      },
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
    const identity = toToolCallIdentity(message);
    const status = toolCallStatus(message, announced);
    const locations = toolLocations(message);
    if (!announced) {
      this.announcedCalls.set(message.id, {
        ...identity,
        ...(isNonEmptyArray(locations) ? { locations } : {}),
        ...(isNotNil(message.input) ? { rawInput: message.input } : {}),
      });
      return this.send(session, {
        sessionUpdate: 'tool_call',
        toolCallId: message.id,
        title: identity.title,
        name: identity.name,
        // The boundary cast is exact: the neutral identity's kind is a plain
        // string, and every value this agent builds is a known tool kind.
        kind: identity.kind as ToolKind,
        status,
        // A call that completes without an intermediate loading message is
        // announced and completed in one message: the announce must carry the
        // result content, or a one-shot call's output never reaches the
        // client.
        ...(message.loading === true
          ? {}
          : { content: toV1ToolCallContent(message) }),
        ...(isNonEmptyArray(locations) ? { locations } : {}),
        ...(isNotNil(message.input) ? { rawInput: message.input } : {}),
      });
    }
    return this.send(session, {
      sessionUpdate: 'tool_call_update',
      toolCallId: message.id,
      status,
      content: toV1ToolCallContent(message),
      ...(isNonEmptyArray(locations) ? { locations } : {}),
      ...(isNotNil(message.output) ? { rawOutput: message.output } : {}),
    });
  }

  public notifyNotice(
    session: SessionRef,
    message: GenericMessage
  ): Promise<void> {
    if (!this.gates.notices) return Promise.resolve();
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
    if (!this.gates.plan) {
      // Without the `plan` capability the client only knows the plain `plan`
      // variant: a whole-board snapshot without an id.
      return this.send(session, { sessionUpdate: 'plan', entries });
    }
    return this.send(session, {
      sessionUpdate: 'plan_update',
      plan: { type: 'items', planId, entries },
    });
  }

  public notifyPlanRemoved(session: SessionRef, planId: string): Promise<void> {
    if (!this.gates.plan) {
      // A plain client has no removal variant: an empty board clears the
      // checklist instead of leaving the settled batch's entries behind.
      return this.send(session, { sessionUpdate: 'plan', entries: [] });
    }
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
    if (!this.gates.compaction) return Promise.resolve();
    return this.send(session, {
      sessionUpdate: 'compaction_update',
      compactionId: report.compactionId,
      status: report.status,
      ...(report.error === undefined ? {} : { error: report.error }),
    });
  }

  public notifySubagentState(
    session: SessionRef,
    announcement: SubagentAnnouncement
  ): Promise<void> {
    if (!this.gates.subagents) return Promise.resolve();
    return this.send(session, {
      sessionUpdate: 'subagent_update',
      sessionId: announcement.sessionId,
      title: announcement.title,
      description: announcement.description,
      state: toV1StateUpdate(announcement.state),
    });
  }

  public notifyDelegateToolCall(
    session: SessionRef,
    call: DelegateToolCall
  ): Promise<void> {
    // The `session` content blocks reference child sessions; a client without
    // the `subagents` capability gets neither them nor the announcements.
    if (!this.gates.subagents) return Promise.resolve();
    const content = call.childSessionIds.map(sessionId => ({
      type: 'session' as const,
      sessionId,
    }));
    const announced = this.announcedCalls.has(call.toolCallId);
    this.announcedCalls.set(call.toolCallId, {
      name: delegateTask.name,
      kind: delegateTask.acpKind ?? 'other',
      title: delegateTask.name,
    });
    if (announced) {
      return this.send(session, {
        sessionUpdate: 'tool_call_update',
        toolCallId: call.toolCallId,
        status: call.settled ? 'completed' : 'in_progress',
        content,
      });
    }
    return this.send(session, {
      sessionUpdate: 'tool_call',
      toolCallId: call.toolCallId,
      title: delegateTask.name,
      name: delegateTask.name,
      kind: delegateTask.acpKind ?? 'other',
      status: 'in_progress',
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

/** Text content first, then one flat v1 `Diff` block per file part that knows
 *  the changed contents. Terminal content is never sent: shell output stays
 *  text. */
function toV1ToolCallContent(message: ToolCallMessage): ToolCallContent[] {
  const content: ToolCallContent[] = [
    {
      type: 'content',
      content: { type: 'text', text: message.content },
    },
  ];
  const diffs = (message.parts ?? []).flatMap((part): ToolCallContent[] => {
    if (part.type !== MessagePartType.DIFF || part.newText === undefined) {
      return [];
    }
    // A diff without `oldText` adds the file; v1 spells that as an absent
    // `oldText` rather than an operation discriminator.
    return [
      {
        type: 'diff',
        path: part.path,
        newText: part.newText,
        ...(isNonEmptyString(part.oldText) ? { oldText: part.oldText } : {}),
      },
    ];
  });
  if (isNonEmptyArray(diffs)) content.push(...diffs);
  return content;
}

/** Renders a neutral lifecycle snapshot as the v1 state update. The spread is
 *  load-bearing: v1's `StateUpdate` union has no arm for the snapshot type
 *  itself, but the spread literal satisfies its open arm through the index
 *  signature, where the named type does not assign. */
function toV1StateUpdate(snapshot: SessionStateSnapshot): StateUpdate {
  return { ...snapshot };
}

type BooleanConfigOption = Extract<ConfigOption, { type: 'boolean' }>;

/** Maps the neutral option set onto the v1 wire shape: options are keyed by
 *  `id`, and the boolean type requires the client's
 *  `session.configOptions.boolean` capability. */
export function toV1ConfigOptions(
  options: ConfigOption[],
  capabilities: ClientCapabilities | undefined
): SessionConfigOption[] {
  const booleansAdvertised = isNotNil(
    capabilities?.session?.configOptions?.boolean
  );
  return options.map(option => toV1ConfigOption(option, booleansAdvertised));
}

function toV1ConfigOption(
  option: ConfigOption,
  booleansAdvertised: boolean
): SessionConfigOption {
  if (option.type !== 'boolean') {
    return {
      type: 'select',
      id: option.id,
      name: option.name,
      category: option.category,
      currentValue: option.currentValue,
      options: option.options,
    };
  }
  return booleansAdvertised
    ? {
        type: 'boolean',
        id: option.id,
        name: option.name,
        description: option.description,
        currentValue: option.currentValue,
      }
    : toBooleanSelectFallback(option);
}

/** The `off`/`on` select fallback for a boolean option: a v1 client without
 *  the boolean capability cannot render the boolean type, but every
 *  configOptions-capable client renders a select. */
function toBooleanSelectFallback(
  option: BooleanConfigOption
): SessionConfigOption {
  return {
    type: 'select',
    id: option.id,
    name: option.name,
    description: option.description,
    currentValue: option.currentValue ? AUTO_APPROVE_ON : AUTO_APPROVE_OFF,
    options: [
      { value: AUTO_APPROVE_OFF, name: 'Off' },
      { value: AUTO_APPROVE_ON, name: 'On' },
    ],
  };
}

/** Maps a v1 `session/set_config_option` request onto the neutral payload:
 *  v1's value-id arm carries no `type` discriminator, so the type is
 *  recovered from the value, and the select fallback maps `off`/`on` back to
 *  the boolean they stand for. */
export function toNeutralConfigOptionRequest(
  request: SetSessionConfigOptionRequest
): SetConfigOptionRequest {
  const { configId, value } = request;
  // eslint-disable-next-line @typescript-eslint/no-unsafe-enum-comparison
  if (configId === ConfigOptionId.AUTO_APPROVE && typeof value === 'string') {
    return { configId, type: 'boolean', value: toAutoApproveBoolean(value) };
  }
  return {
    configId,
    type: typeof value === 'boolean' ? 'boolean' : 'id',
    value,
  };
}

function toAutoApproveBoolean(value: string): boolean {
  if (value === AUTO_APPROVE_ON) return true;
  if (value === AUTO_APPROVE_OFF) return false;
  throw RequestError.invalidParams(
    undefined,
    `Unknown value \`${value}\` for the \`${ConfigOptionId.AUTO_APPROVE}\` option.`
  );
}

/** Builds the v1 `session/request_permission` payload builder: v1 carries the
 *  call's full `ToolCallUpdate` instead of v2's `title`/`subject`, so the
 *  client can render the dialog from the payload alone. */
export function toV1PermissionPayload(
  sink: V1UpdateSink
): PermissionPayloadBuilder {
  return (session, request, permissionOptions) => ({
    sessionId: session.sessionId,
    toolCall: toPermissionToolCall(
      sink.announcedToolCallOf(request.toolCallId),
      request
    ),
    options: permissionOptions,
  });
}

function toPermissionToolCall(
  announced: Optional<AnnouncedToolCall>,
  request: UserInputRequest<ToolSelectionOption>
): ToolCallUpdate {
  const toolCallId = request.toolCallId;
  if (!isNonEmptyString(toolCallId)) {
    // Unreachable through `requestPermissionFromClient`, which only builds a
    // payload for a tool-gated request — a miss here is a wiring bug.
    throw RequestError.internalError(
      undefined,
      'A permission request without a tool call id cannot be presented.'
    );
  }
  return {
    toolCallId,
    // The call awaits the user's answer, so it presents as pending.
    status: 'pending',
    ...(announced.hasValue()
      ? toAnnouncedToolCallUpdate(announced.value())
      : { title: request.title ?? 'Permission required' }),
  };
}

function toAnnouncedToolCallUpdate(
  announced: AnnouncedToolCall
): Pick<ToolCallUpdate, 'name' | 'kind' | 'title' | 'locations' | 'rawInput'> {
  return {
    name: announced.name,
    kind: announced.kind as ToolKind,
    title: announced.title,
    ...(announced.locations === undefined
      ? {}
      : { locations: announced.locations }),
    ...(isNotNil(announced.rawInput) ? { rawInput: announced.rawInput } : {}),
  };
}

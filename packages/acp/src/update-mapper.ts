import type {
  AgentContext,
  PermissionOption,
  PermissionOptionKind,
  SessionUpdate,
  ToolCallStatus,
  ToolKind,
} from '@agentclientprotocol/sdk';
import {
  type InputOption,
  type Session,
  ToolSelectionOption,
} from '@eccentric-agent/core';
import {
  type AssistantMessage,
  type GenericMessage,
  type Message,
  MessageType,
  type ToolCallMessage,
} from '@eccentric-agent/utils';
import { logSession } from './logger';

/** Everything a turn needs to map agent messages onto `session/update`s. */
export interface ForwardMessageState {
  client: AgentContext;
  session: Session;
  track: (notification: Promise<void>) => void;
  forwarded: Map<string, number>;
  announcedToolCalls: Set<string>;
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
 *  first message announces the call with its description as the title,
 *  later ones carry the tool's output as content. */
export async function notifyToolCall(
  client: AgentContext,
  session: Session,
  message: ToolCallMessage,
  announced: boolean
): Promise<void> {
  const status = toolCallStatus(message);
  const update: SessionUpdate = announced
    ? {
        sessionUpdate: 'tool_call_update',
        toolCallId: message.id,
        status,
        content: [
          {
            type: 'content',
            content: { type: 'text', text: message.content },
          },
        ],
      }
    : {
        sessionUpdate: 'tool_call',
        toolCallId: message.id,
        name: message.toolCallId,
        kind: toolKind(message.toolCallId),
        title: message.content,
        status,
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

function toolCallStatus(message: ToolCallMessage): ToolCallStatus {
  if (message.loading === true) return 'in_progress';
  return message.failure ? 'failed' : 'completed';
}

/** Core tools carry no category metadata, so the coarse ACP kind is derived
 *  from the internal name; anything unmapped renders as `other`. */
export const TOOL_KINDS: Record<string, ToolKind> = {
  create_file: 'edit',
  replace_in_file: 'edit',
  read_file: 'read',
  screen_capture: 'read',
  grep: 'search',
  find_file: 'search',
  find_in_file: 'search',
  web_search: 'search',
  shell: 'execute',
  web_fetch: 'fetch',
};

function toolKind(internalName: string): ToolKind {
  return TOOL_KINDS[internalName] ?? 'other';
}

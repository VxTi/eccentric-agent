import type { ModelMessage } from 'ai';
import { vi } from 'vitest';
import { ContextStore } from '../context-store';
import { NotifierChannel } from '../events/notifier';
import { MessageType, type ToolCallMessage } from '@eccentric-agent/utils';
import { mockSession } from './session-fixtures';
import type { Session } from '../session/session';

export function toolMessage(
  id: string,
  toolCallId: string,
  extra: Partial<ToolCallMessage> = {}
): ToolCallMessage {
  return {
    id,
    type: MessageType.TOOL_CALL,
    content: id,
    toolCallId,
    ...extra,
  };
}

function numbered(from: number, to: number): string {
  const lines: string[] = [];
  for (let n = from; n <= to; n++) lines.push(`${n}\tline ${n}`);
  return lines.join('\n');
}

export function readMsg(
  id: string,
  filePath: string,
  from: number,
  to: number
): ModelMessage {
  return {
    role: 'tool',
    content: [
      {
        type: 'tool-result',
        toolCallId: id,
        toolName: 'read_file',
        output: {
          type: 'json',
          value: { ok: true, data: { content: numbered(from, to), filePath } },
        },
      },
    ],
  };
}

export function editMsg(id: string, filePath: string): ModelMessage {
  return {
    role: 'tool',
    content: [
      {
        type: 'tool-result',
        toolCallId: id,
        toolName: 'replace_in_file',
        output: {
          type: 'json',
          value: { ok: true, data: { filePath, bytesWritten: 1 } },
        },
      },
    ],
  };
}

export function failedEditMsg(id: string): ModelMessage {
  return {
    role: 'tool',
    content: [
      {
        type: 'tool-result',
        toolCallId: id,
        toolName: 'replace_in_file',
        output: {
          type: 'json',
          value: { ok: false, data: 'No line matches `leadingAnchor`.' },
        },
      },
    ],
  };
}

/** Read and edit results for the same file in one tool message. */
export function sameMessageMsg(
  readId: string,
  editId: string,
  filePath: string
): ModelMessage {
  return {
    role: 'tool',
    content: [
      {
        type: 'tool-result',
        toolCallId: readId,
        toolName: 'read_file',
        output: {
          type: 'json',
          value: { ok: true, data: { content: numbered(1, 50), filePath } },
        },
      },
      {
        type: 'tool-result',
        toolCallId: editId,
        toolName: 'replace_in_file',
        output: {
          type: 'json',
          value: { ok: true, data: { filePath, bytesWritten: 1 } },
        },
      },
    ],
  };
}

/** `create_file` reports only `success`; its path comes from the tool call. */
export function createCall(id: string, filePath: string): ModelMessage[] {
  return [
    {
      role: 'assistant',
      content: [
        {
          type: 'tool-call',
          toolCallId: id,
          toolName: 'create_file',
          input: { path: filePath, content: '' },
        },
      ],
    },
    {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: id,
          toolName: 'create_file',
          output: {
            type: 'json',
            value: { ok: true, data: { success: true } },
          },
        },
      ],
    },
  ];
}

export function contentAt(messages: ModelMessage[], index: number): string {
  const message = messages[index];
  if (message === undefined || !Array.isArray(message.content)) {
    throw new Error(`no tool content at ${index}`);
  }
  const part = message.content[0] as unknown as {
    output: { value: { data: { content: string } } };
  };
  return part.output.value.data.content;
}

export function store(cwd: string, ...messages: ModelMessage[]): ContextStore {
  const context = new ContextStore(cwd);
  context.appendResponseMessage(messages);
  return context;
}

/**
 * A real `NotifierChannel`, so the interceptor pipeline and notifier binding
 * stay live; tests assert emissions by passing their own notifier spy.
 */
export function mockNotifierChannel<T>(
  updates: Partial<{
    channelId: string;
    session: Session;
    notifier: (arg: T) => unknown;
    interceptors: ((arg: T) => T)[];
  }> = {}
): NotifierChannel<T> {
  return new NotifierChannel<T>(
    updates.channelId ?? 'mock-notifier-channel',
    updates.session ?? mockSession(),
    updates.notifier ?? vi.fn(),
    updates.interceptors ?? []
  );
}

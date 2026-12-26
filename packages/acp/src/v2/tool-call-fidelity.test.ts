import { describe, expect, it, vi } from 'vitest';
import type { AgentContext } from '@agentclientprotocol/sdk/experimental/v2';
import {
  MessagePartType,
  MessageType,
  makeDiffMessagePart,
  type ToolCallMessage,
} from '@eccentric-agent/utils';
import { mockSession } from '@eccentric-agent/core/__testutils__';
import { V2UpdateSink } from './updates';

const SESSION = mockSession({ sessionId: 'session-1' });

function makeClient(): { client: AgentContext; updates: unknown[] } {
  const updates: unknown[] = [];
  const client = {
    notify: vi.fn((_method: string, params: unknown) => {
      updates.push(params);
      return Promise.resolve();
    }),
  } as unknown as AgentContext;
  return { client, updates };
}

function toolMessage(props: {
  id: string;
  toolCallId: string;
  content: string;
  loading?: boolean;
  failure?: boolean;
  input?: unknown;
  output?: unknown;
  parts?: ToolCallMessage['parts'];
}): ToolCallMessage {
  return {
    type: MessageType.TOOL_CALL,
    id: props.id,
    toolCallId: props.toolCallId,
    content: props.content,
    ...(props.loading === undefined ? {} : { loading: props.loading }),
    ...(props.failure === undefined ? {} : { failure: props.failure }),
    ...(props.input === undefined ? {} : { input: props.input }),
    ...(props.output === undefined ? {} : { output: props.output }),
    ...(props.parts === undefined ? {} : { parts: props.parts }),
  };
}

async function notify(
  message: ToolCallMessage,
  announced: boolean
): Promise<unknown[]> {
  const { client, updates } = makeClient();
  await new V2UpdateSink(client).notifyToolCall(SESSION.id, message, announced);
  // Every notification is a `session/update`; the payload of interest is
  // its `update` member.
  return updates.map(params => (params as { update: unknown }).update);
}

describe('notifyToolCall announcement', () => {
  it('announces a queued call as pending with the display name, kind, locations and rawInput', async () => {
    const updates = await notify(
      toolMessage({
        id: 'call-1',
        toolCallId: 'replace_in_file',
        content: 'Editing `a.ts`',
        loading: true,
        input: { filePath: 'src/a.ts', oldString: 'a', newString: 'b' },
      }),
      false
    );

    expect(updates).toEqual([
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call-1',
        name: 'Replace in file',
        kind: 'edit',
        title: 'Editing `a.ts`',
        status: 'pending',
        locations: [{ path: 'src/a.ts' }],
        rawInput: { filePath: 'src/a.ts', oldString: 'a', newString: 'b' },
      },
    ]);
  });

  it('reports a call that started running as in_progress', async () => {
    const updates = await notify(
      toolMessage({
        id: 'call-1',
        toolCallId: 'replace_in_file',
        content: 'Editing `a.ts`',
        loading: true,
      }),
      true
    );

    expect(updates).toEqual([
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call-1',
        status: 'in_progress',
        content: [
          {
            type: 'content',
            content: { type: 'text', text: 'Editing `a.ts`' },
          },
        ],
      },
    ]);
  });

  it('announces a tool without a path-bearing input without locations', async () => {
    const updates = await notify(
      toolMessage({
        id: 'call-1',
        toolCallId: 'shell',
        content: 'run ls',
        loading: true,
        input: { command: 'ls' },
      }),
      false
    );

    expect(updates[0]).toMatchObject({
      sessionUpdate: 'tool_call_update',
      name: 'Shell',
      kind: 'execute',
      status: 'pending',
      rawInput: { command: 'ls' },
    });
    expect(updates[0]).not.toHaveProperty('locations');
  });

  it('falls back to the internal name and the other kind for an unregistered tool', async () => {
    const updates = await notify(
      toolMessage({
        id: 'call-1',
        toolCallId: 'mystery_tool',
        content: 'doing the thing',
        loading: true,
      }),
      false
    );

    expect(updates[0]).toMatchObject({
      sessionUpdate: 'tool_call_update',
      name: 'mystery_tool',
      kind: 'other',
      status: 'pending',
    });
  });

  it('reports a failed call with the failed status', async () => {
    const updates = await notify(
      toolMessage({
        id: 'call-1',
        toolCallId: 'read_file',
        content: 'permission denied',
        loading: false,
        failure: true,
      }),
      true
    );

    expect(updates[0]).toMatchObject({
      sessionUpdate: 'tool_call_update',
      status: 'failed',
    });
  });

  it.each`
    toolCallId        | expectedPath  | expectedLine
    ${'read_file'}    | ${'src/a.ts'} | ${7}
    ${'find_in_file'} | ${'src/a.ts'} | ${undefined}
    ${'create_file'}  | ${'src/a.ts'} | ${undefined}
  `(
    'sends a location with the path for $toolCallId',
    async ({ toolCallId, expectedPath, expectedLine }) => {
      const updates = await notify(
        toolMessage({
          id: 'call-1',
          toolCallId,
          content: 'title',
          loading: true,
          input:
            toolCallId === 'create_file'
              ? { path: 'src/a.ts', content: 'hi' }
              : toolCallId === 'read_file'
                ? {
                    filePath: 'src/a.ts',
                    selection: { fromLineNumber: 7, lineCount: 3 },
                  }
                : { filePath: 'src/a.ts', pattern: 'hi' },
        }),
        false
      );

      const location = (
        updates[0] as { locations?: Array<{ path: string; line?: number }> }
      ).locations?.[0];
      expect(location?.path).toBe(expectedPath);
      expect(location?.line).toBe(expectedLine);
    }
  );
});

describe('notifyToolCall completion', () => {
  it('carries the result as rawOutput and diff parts as a v2 diff content block', async () => {
    const updates = await notify(
      toolMessage({
        id: 'call-1',
        toolCallId: 'replace_in_file',
        content: 'Edited `a.ts`',
        loading: false,
        output: { filePath: 'src/a.ts', matchKind: 'exact', occurrences: 1 },
        parts: [
          makeDiffMessagePart('src/a.ts', 'const a = 1;', 'const a = 2;'),
        ],
      }),
      true
    );

    expect(updates).toEqual([
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call-1',
        status: 'completed',
        content: [
          {
            type: 'content',
            content: { type: 'text', text: 'Edited `a.ts`' },
          },
          {
            type: 'diff',
            changes: [{ operation: 'modify', path: 'src/a.ts' }],
          },
        ],
        rawOutput: { filePath: 'src/a.ts', matchKind: 'exact', occurrences: 1 },
      },
    ]);
  });

  it('reports a newly created file as an add change', async () => {
    const updates = await notify(
      toolMessage({
        id: 'call-1',
        toolCallId: 'create_file',
        content: 'Wrote to `b.ts`',
        loading: false,
        output: { success: true },
        parts: [makeDiffMessagePart('src/b.ts', '', 'fresh contents')],
      }),
      true
    );

    const update = updates[0] as {
      content: Array<{ type: string; changes?: unknown }>;
    };
    const diff = update.content.find(block => block.type === 'diff');
    expect(diff).toEqual({
      type: 'diff',
      changes: [{ operation: 'add', path: 'src/b.ts' }],
    });
  });

  it('keeps shell output as plain text content without terminal blocks', async () => {
    const updates = await notify(
      toolMessage({
        id: 'call-1',
        toolCallId: 'shell',
        content: 'file listing',
        loading: false,
        output: { exitCode: 0 },
      }),
      true
    );

    expect(updates).toEqual([
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call-1',
        status: 'completed',
        content: [
          {
            type: 'content',
            content: { type: 'text', text: 'file listing' },
          },
        ],
        rawOutput: { exitCode: 0 },
      },
    ]);
  });

  it('reports a diff-less part set without a diff block', async () => {
    const updates = await notify(
      toolMessage({
        id: 'call-1',
        toolCallId: 'replace_in_file',
        content: 'Edited `a.ts`',
        loading: false,
        parts: [
          {
            type: MessagePartType.DIFF,
            path: 'src/a.ts',
            rows: [],
            lineCounts: { previous: 0, current: 0 },
          },
        ],
      }),
      true
    );

    const update = updates[0] as { content: Array<{ type: string }> };
    expect(update.content.map(block => block.type)).toEqual(['content']);
  });
});

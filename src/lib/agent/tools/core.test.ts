import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolSet } from 'ai';
import * as z from 'zod';
import { Notifier, type NotifierChannel } from '../../events/notifier';
import { Result } from '@/utils';
import { type EmittableMessage, MessageType } from '../../types/messages';
import type { AgentBase } from '../agent-base';
import { makeToolSet } from './core';
import {
  createTool,
  ToolSelectionOption,
  type SomeTool,
} from './tool-definition';

const { emitted, requestUserInputMock } = vi.hoisted(() => ({
  emitted: [] as EmittableMessage[],
  requestUserInputMock: vi.fn(),
}));

vi.mock('../../events/emitters/messaging', async importOriginal => {
  const actual =
    await importOriginal<typeof import('../../events/emitters/messaging')>();
  return {
    ...actual,
    emitMessage: vi.fn((message: EmittableMessage) => {
      emitted.push(message);
    }),
  };
});

vi.mock('../../events/emitters/user-input', () => ({
  requestUserInput: requestUserInputMock,
}));

class RecordingNotifier extends Notifier {
  public readonly messages: unknown[] = [];

  public override subscribe<T>(
    channelId: string,
    cb: (message: T) => void
  ): NotifierChannel<T> {
    return super.subscribe(channelId, (message: T) => {
      this.messages.push(message);
      cb(message);
    });
  }
}

const agent = {} as unknown as AgentBase;

const loudTool = createTool({
  internalName: 'loud_tool',
  name: 'Loud Tool',
  description: 'A tool that notifies',
  inputSchema: z.object({}),
  outputSchema: z.object({ ok: z.boolean() }),
  handle: () => Result.Ok({ data: { ok: true } }),
  inputToString: () => 'loud input notice',
  outputToString: () => 'loud output notice',
});

const quietTool = createTool({
  internalName: 'quiet_tool',
  name: 'Quiet Tool',
  description: 'A quiet tool',
  quiet: true,
  inputSchema: z.object({}),
  outputSchema: z.object({ ok: z.boolean() }),
  handle: () => Result.Ok({ data: { ok: true } }),
  inputToString: () => 'quiet input notice',
  outputToString: () => 'quiet output notice',
});

const quietFailingTool = createTool({
  internalName: 'quiet_failing_tool',
  name: 'Quiet Failing Tool',
  description: 'A quiet tool that fails',
  quiet: true,
  inputSchema: z.object({}),
  outputSchema: z.object({ ok: z.boolean() }),
  handle: () => Result.Error('boom'),
  inputToString: () => 'quiet failing input notice',
  outputToString: () => 'quiet failing output notice',
});

const approvalTool = createTool({
  internalName: 'approval_tool',
  name: 'Approval Tool',
  description: 'A tool that requires approval',
  inputSchema: z.object({}),
  outputSchema: z.object({ ok: z.boolean() }),
  handle: () => Result.Ok({ data: { ok: true } }),
  inputToString: () => 'approval input notice',
  outputToString: () => 'approval output notice',
  requiresApproval: () => true,
  onOptionSelect: ({ option }) => option,
});

async function executeTool(toolSet: ToolSet, internalName: string) {
  const execute = toolSet[internalName]!.execute as unknown as (
    input: unknown
  ) => Promise<unknown>;
  return execute({});
}

describe('makeToolSet quiet flag', () => {
  it('a loud tool notifies its input and output messages', async () => {
    const notifier = new RecordingNotifier();
    const toolSet = makeToolSet(
      [loudTool] as SomeTool[],
      notifier,
      new AbortController().signal,
      agent
    );

    await executeTool(toolSet, 'loud_tool');

    expect(notifier.messages).toHaveLength(2);
    const [inputNotice, outputNotice] = notifier.messages as [
      { loading: boolean; content: string },
      { loading: boolean; content: string },
    ];
    expect(inputNotice).toMatchObject({
      loading: true,
      content: 'loud input notice',
    });
    expect(outputNotice.loading).toBe(false);
    expect(outputNotice.content).toContain('loud output notice');
  });

  it('a quiet tool notifies nothing', async () => {
    const notifier = new RecordingNotifier();
    const toolSet = makeToolSet(
      [quietTool] as SomeTool[],
      notifier,
      new AbortController().signal,
      agent
    );

    await executeTool(toolSet, 'quiet_tool');

    expect(notifier.messages).toHaveLength(0);
  });

  it('a quiet tool that fails still notifies', async () => {
    const notifier = new RecordingNotifier();
    const toolSet = makeToolSet(
      [quietFailingTool] as SomeTool[],
      notifier,
      new AbortController().signal,
      agent
    );

    await executeTool(toolSet, 'quiet_failing_tool');

    expect(notifier.messages).toHaveLength(1);
    expect(notifier.messages[0]).toMatchObject({ failure: true });
  });
});

describe('makeToolSet message routing', () => {
  beforeEach(() => {
    emitted.length = 0;
  });

  it('ordinary input and output notifications emit TOOL_CALL rows stamped with the internal tool name', async () => {
    const notifier = new RecordingNotifier();
    const toolSet = makeToolSet(
      [loudTool] as SomeTool[],
      notifier,
      new AbortController().signal,
      agent
    );

    await executeTool(toolSet, 'loud_tool');

    const toolCalls = emitted.filter(
      message => message.type === MessageType.TOOL_CALL
    ) as Array<{ toolCallId: string; content: string }>;

    expect(toolCalls).toHaveLength(2);
    expect(toolCalls[0]).toMatchObject({
      toolCallId: 'loud_tool',
      content: 'loud input notice',
      loading: true,
    });
    expect(toolCalls[1]).toMatchObject({
      toolCallId: 'loud_tool',
      loading: false,
    });
    expect(toolCalls[1]!.content).toContain('loud output notice');
  });
});

describe('makeToolSet approval denial', () => {
  beforeEach(() => {
    requestUserInputMock.mockReset();
  });

  it('a denied tool emits a terminal loading:false notification', async () => {
    requestUserInputMock.mockResolvedValue([
      { value: ToolSelectionOption.DENY },
    ]);
    const notifier = new RecordingNotifier();
    const toolSet = makeToolSet(
      [approvalTool] as SomeTool[],
      notifier,
      new AbortController().signal,
      agent
    );

    const result = (await executeTool(toolSet, 'approval_tool')) as {
      ok: boolean;
    };

    expect(result.ok).toBe(false);
    const last = notifier.messages.at(-1) as {
      loading: boolean;
      content: string;
    };
    expect(last.loading).toBe(false);
    expect(last.content).toContain('denied');
  });

  it('a cancelled approval emits a terminal loading:false notification', async () => {
    requestUserInputMock.mockResolvedValue([
      { value: ToolSelectionOption.ALLOW, cancelled: true },
    ]);
    const notifier = new RecordingNotifier();
    const toolSet = makeToolSet(
      [approvalTool] as SomeTool[],
      notifier,
      new AbortController().signal,
      agent
    );

    const result = (await executeTool(toolSet, 'approval_tool')) as {
      ok: boolean;
    };

    expect(result.ok).toBe(false);
    const last = notifier.messages.at(-1) as {
      loading: boolean;
      content: string;
    };
    expect(last.loading).toBe(false);
    expect(last.content).toContain('cancelled');
  });
});

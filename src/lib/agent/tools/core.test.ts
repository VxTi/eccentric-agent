import { describe, expect, it } from 'vitest';
import type { ToolSet } from 'ai';
import * as z from 'zod';
import { Notifier, type NotifierChannel } from '../../events/notifier';
import { Result } from '../../result';
import type { AgentBase } from '../agent-base';
import { makeToolSet } from './core';
import { createTool, type SomeTool } from './tool-definition';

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

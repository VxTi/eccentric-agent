import { describe, expect, it, vi } from 'vitest';
import type { AgentBase } from '../../../../lib/agent/agent-base';
import type { NotifierChannel } from '../../../../lib/events/notifier';
import type { ToolChannelParams } from '../tool-definition';
import { reportTaskStatus } from './report-task-status';

type HandleInput = Parameters<typeof reportTaskStatus.handle>[0];

/** Runs the tool against a recording channel and the given fake agent. */
function runTool(agent: unknown, input: { status: string }) {
  const notified: ToolChannelParams[] = [];
  const channel = {
    notify: (message: ToolChannelParams) => notified.push(message),
  } as unknown as NotifierChannel<ToolChannelParams>;

  const props: Omit<HandleInput, 'input'> = {
    channel,
    signal: new AbortController().signal,
    agent: agent as AgentBase,
  };
  return { notified, result: reportTaskStatus.handle({ input, ...props }) };
}

describe('report_task_status', () => {
  it('invokes the agent status hook with the reported status and notifies nothing', () => {
    const onStatusReport = vi.fn();
    const agent = { onStatusReport } as unknown as AgentBase;
    const { notified, result } = runTool(agent, { status: 'reading files' });

    expect(result).toMatchObject({
      ok: true,
      data: { data: { ok: true } },
    });
    expect(onStatusReport).toHaveBeenCalledOnce();
    expect(onStatusReport).toHaveBeenCalledWith('reading files');
    // The scheduler reports through the deferred-task record; the channel
    // must stay untouched.
    expect(notified).toHaveLength(0);
  });

  it('resolves as an error without invoking any hook for a non-task agent', () => {
    const agent = {} as unknown as AgentBase;
    const { notified, result } = runTool(agent, { status: 'reading files' });

    expect(result).toMatchObject({
      ok: false,
      error: '`report_task_status` is only available to delegated task agents.',
    });
    expect(notified).toHaveLength(0);
  });
});

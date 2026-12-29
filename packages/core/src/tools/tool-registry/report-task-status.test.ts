import { describe, expect, it, vi } from 'vitest';
import { mockAgent } from '../../__testutils__';
import type { IAgent } from '../../agent-base';
import type { ToolChannelParams } from '../tool-definition';
import { mockNotifierChannel } from '../../__testutils__/message-fixtures';
import { mockToolContext } from '../../__testutils__/tool-fixtures';
import { reportTaskStatus } from './report-task-status';

/** Runs the tool against a recording channel and the given mock agent. */
function runTool(agent: IAgent, input: { status: string }) {
  const notified: ToolChannelParams[] = [];
  const channel = mockNotifierChannel<ToolChannelParams>({
    notifier: (message: ToolChannelParams) => notified.push(message),
  });
  const toolContext = mockToolContext({ agent, channel });

  return {
    notified,
    result: reportTaskStatus.handle({ input, toolContext }),
  };
}

describe('report_task_status', () => {
  it('invokes the agent status hook with the reported status and notifies nothing', () => {
    const onStatusReport = vi.fn();
    const agent = { onStatusReport } as unknown as IAgent;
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
    const agent = mockAgent();
    const { notified, result } = runTool(agent, { status: 'reading files' });

    expect(result).toMatchObject({
      ok: false,
      error: '`report_task_status` is only available to delegated task agents.',
    });
    expect(notified).toHaveLength(0);
  });
});

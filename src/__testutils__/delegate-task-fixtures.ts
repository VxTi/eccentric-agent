import { Result } from '../lib/result';
import { type TaskComplexity } from '../lib/agent/inference';
import { type AgentBase } from '../lib/agent/agent-base';
import { type NotifierChannel } from '../lib/events/notifier';
import { type ToolChannelParams } from '../lib/agent/tools/tool-definition';
import { delegateTask } from '../lib/agent/tools/tool-registry/delegate-task';
import { subAgentMock } from './mock-sub-agent';

export type Task = {
  name: string;
  goal: string;
  dependsOn?: string[];
  complexity?: TaskComplexity;
};

export type HandleResult = Awaited<ReturnType<typeof delegateTask.handle>>;

const channel = {
  notify: () => {},
  addInterceptor: () => {},
} as unknown as NotifierChannel<ToolChannelParams>;

/** Yields to the macrotask queue so pending agent promises can settle. */
export function tick(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0));
}

/**
 * Starts the batch on a fresh signal; the test keeps the agent so it can
 * assert against `agent.cwd` and friends.
 */
export function run(agent: AgentBase, tasks: Task[]): Promise<HandleResult> {
  return Promise.resolve(
    delegateTask.handle({
      input: { tasks },
      channel,
      signal: new AbortController().signal,
      agent,
    })
  );
}

/** Resolves the agent started for `name`, Ok or Error. */
export function complete(name: string, ok = true): void {
  const resolve = subAgentMock.resolvers.get(name);
  if (!resolve) throw new Error(`no agent was started for "${name}"`);
  resolve(
    ok ? Result.Ok(`done:${name}`) : Result.Error(new Error(`fail:${name}`))
  );
}

/** Names of the agents constructed so far, in arrival order. */
export function started(): string[] {
  return subAgentMock.calls.map(call => call.name);
}

/** The per-task results of a successful handle result. */
export function resultsOf(result: HandleResult): {
  taskName: string;
  taskResult: string;
  success: boolean;
}[] {
  if (!result.ok) throw new Error('expected a successful handle result');
  return result.data.data.results;
}

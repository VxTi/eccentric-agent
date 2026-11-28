import type { AgentBase } from '../../../../lib/agent/agent-base';
import type { NotifierChannel } from '../../../../lib/events/notifier';
import type { ToolChannelParams } from '../tool-definition';
// Enter through the store first: delegate-task -> tools/registry -> Agent ->
// state/index forms a cycle, and the store must be the module that kicks off
// that evaluation (as the app does), otherwise the registry sees a half-built
// delegate_task. Mirrors the note in state/agent-slice.test.ts.
import '../../../state/store';
import { createAgent } from '@__testutils__/agent-fixtures';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Result } from '../../../../lib/result';
import { TaskComplexity } from '../../inference';
import { delegateTask } from './delegate-task';

/** One recorded `SubAgent` construction, in arrival order. */
interface SubAgentCall {
  name: string;
  complexity: TaskComplexity | undefined;
  cwd: string;
}

/** The subset of the real options the mock records and schedules against. */
interface MockSubAgentOptions {
  summary: string;
  goal: string;
  complexity: TaskComplexity | undefined;
  cwd: string;
  callback: (result: unknown) => void;
}

/**
 * Recording state for the mocked `SubAgent`: every construction is appended
 * to `calls`, and each pending agent registers its resolver in `resolvers` so
 * a test decides when (and whether) it completes. Created with `vi.hoisted`
 * because `vi.mock` factories are hoisted above top-level declarations and
 * run during the import phase, before this file's own statements execute.
 */
const subAgentMock: {
  calls: SubAgentCall[];
  resolvers: Map<string, (result: unknown) => void>;
} = vi.hoisted(() => ({
  calls: [],
  resolvers: new Map(),
}));

// Control SubAgent from the test: record each construction and hand back a
// resolver so a test decides when (and whether) an agent succeeds. Mocking it
// also keeps the real inference/model chain out of these tests.
vi.mock('../../sub-agent', () => ({
  SubAgent: class {
    private options: MockSubAgentOptions;

    constructor(options: MockSubAgentOptions) {
      this.options = options;
      subAgentMock.calls.push({
        name: options.summary,
        complexity: options.complexity,
        cwd: options.cwd,
      });
    }

    start(): void {
      const { options } = this;
      void new Promise<unknown>(resolve => {
        subAgentMock.resolvers.set(options.summary, resolve);
      }).then(options.callback);
    }
  },
}));

type Task = {
  name: string;
  goal: string;
  dependsOn?: string[];
  complexity?: TaskComplexity;
};

type HandleResult = Awaited<ReturnType<typeof delegateTask.handle>>;

const channel = {
  notify: () => {},
  addInterceptor: () => {},
} as unknown as NotifierChannel<ToolChannelParams>;

/** Yields to the macrotask queue so pending agent promises can settle. */
function tick(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0));
}

/**
 * Starts the batch on a fresh signal; the test keeps the agent so it can
 * assert against `agent.cwd` and friends.
 */
function run(agent: AgentBase, tasks: Task[]): Promise<HandleResult> {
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
function complete(name: string, ok = true): void {
  const resolve = subAgentMock.resolvers.get(name);
  if (!resolve) throw new Error(`no agent was started for "${name}"`);
  resolve(
    ok ? Result.Ok(`done:${name}`) : Result.Error(new Error(`fail:${name}`))
  );
}

/** Names of the agents constructed so far, in arrival order. */
function started(): string[] {
  return subAgentMock.calls.map(call => call.name);
}

/** The per-task results of a successful handle result. */
function resultsOf(result: HandleResult): {
  taskName: string;
  taskResult: string;
  success: boolean;
}[] {
  if (!result.ok) throw new Error('expected a successful handle result');
  return result.data.data.results;
}

const agent = createAgent('/virtual/cwd');

beforeEach(() => {
  subAgentMock.calls.length = 0;
  subAgentMock.resolvers.clear();
});

describe('delegate_task scheduler', () => {
  it('runs independent tasks in a single concurrent wave', async () => {
    const pending = run(agent, [
      { name: 'a', goal: 'ga' },
      { name: 'b', goal: 'gb' },
    ]);
    await tick();

    // Both agents are constructed before either has completed.
    expect(new Set(started())).toEqual(new Set(['a', 'b']));

    complete('a');
    complete('b');
    const result = await pending;

    expect(resultsOf(result).map(r => r.success)).toEqual([true, true]);
  });

  it('starts a dependent task only after its dependency succeeds', async () => {
    const pending = run(agent, [
      { name: 'a', goal: 'ga' },
      { name: 'b', goal: 'gb', dependsOn: ['a'] },
    ]);
    await tick();

    // Wave 1 is just 'a'; 'b' is held back by its dependency.
    expect(started()).toEqual(['a']);

    complete('a');
    await tick();
    expect(started()).toEqual(['a', 'b']);

    complete('b');
    const result = await pending;
    expect(resultsOf(result)).toEqual([
      { taskName: 'a', success: true, taskResult: 'done:a' },
      { taskName: 'b', success: true, taskResult: 'done:b' },
    ]);
  });

  it('skips a task whose dependency failed without running it', async () => {
    const pending = run(agent, [
      { name: 'a', goal: 'ga' },
      { name: 'b', goal: 'gb', dependsOn: ['a'] },
    ]);
    await tick();

    complete('a', false);
    const result = await pending;

    // 'b' was never constructed, and is reported as a skip.
    expect(started()).toEqual(['a']);
    const b = resultsOf(result).find(r => r.taskName === 'b');
    expect(b?.success).toBe(false);
    expect(b?.taskResult).toMatch(/depend/i);
  });

  it('cascades a skip through a chain of dependents', async () => {
    const pending = run(agent, [
      { name: 'a', goal: 'ga' },
      { name: 'b', goal: 'gb', dependsOn: ['a'] },
      { name: 'c', goal: 'gc', dependsOn: ['b'] },
    ]);
    await tick();

    complete('a', false);
    const result = await pending;

    expect(started()).toEqual(['a']);
    expect(resultsOf(result).map(r => r.success)).toEqual([
      false,
      false,
      false,
    ]);
  });

  it('fails a dependency cycle instead of hanging', async () => {
    const result = await run(agent, [
      { name: 'a', goal: 'ga', dependsOn: ['b'] },
      { name: 'b', goal: 'gb', dependsOn: ['a'] },
    ]);

    // Nothing runs; both are failed with a cycle message.
    expect(subAgentMock.calls).toHaveLength(0);
    const results = resultsOf(result);
    expect(results.map(r => r.success)).toEqual([false, false]);
    expect(results.every(r => /cyclic|unresolved/i.test(r.taskResult))).toBe(
      true
    );
  });

  it('ignores an unknown dependency name rather than deadlocking', async () => {
    const pending = run(agent, [
      { name: 'a', goal: 'ga', dependsOn: ['does-not-exist'] },
    ]);
    await tick();

    expect(started()).toEqual(['a']);
    complete('a');
    const result = await pending;
    expect(resultsOf(result)[0]?.success).toBe(true);
  });

  it('returns results in input order regardless of completion order', async () => {
    const pending = run(agent, [
      { name: 'a', goal: 'ga' },
      { name: 'b', goal: 'gb' },
      { name: 'c', goal: 'gc' },
    ]);
    await tick();

    complete('c');
    complete('a');
    complete('b');
    const result = await pending;

    expect(resultsOf(result).map(r => r.taskName)).toEqual(['a', 'b', 'c']);
  });

  it("passes each task's complexity through to its agent", async () => {
    const pending = run(agent, [
      { name: 'a', goal: 'ga', complexity: TaskComplexity.SIMPLE },
    ]);
    await tick();

    expect(subAgentMock.calls[0]?.complexity).toBe(TaskComplexity.SIMPLE);
    expect(subAgentMock.calls[0]?.cwd).toBe(agent.cwd);
    complete('a');
    await pending;
  });
});

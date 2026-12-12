import type { AgentBase } from '../../agent-base';
import type { NotifierChannel } from '../../../events/notifier';
import type { ToolChannelParams } from '../tool-definition';
import {
  type DeferredTask,
  type EmittableMessage,
  DeferredTaskStatus,
  MessageType,
} from '../../../types/messages';
// Imported before the store below: the store import kicks off the module cycle
// that reaches emitters/messaging, whose vi.mock factory (hoisted to run during
// that evaluation) needs this binding to already be initialized.
import { recordEmitMessage } from '@__testutils__/messaging-mock';
// Enter through the store first: delegate-task -> tools/registry -> Agent ->
// state/index forms a cycle, and the store must be the module that kicks off
// that evaluation (as the app does), otherwise the registry sees a half-built
// delegate_task. Mirrors the note in state/agent-slice.test.ts.
import '../../../state/store';
import { createAgent } from '@__testutils__/agent-fixtures';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Result } from '@/utils';
import { TaskComplexity } from '../../inference';
import { delegateTask } from './delegate-task';

const { emitted } = vi.hoisted(() => ({
  emitted: [] as EmittableMessage[],
}));

vi.mock('../../../../lib/events/emitters/messaging', importOriginal =>
  recordEmitMessage(emitted, importOriginal)
);

/** One recorded `SubAgent` construction, in arrival order. */
interface SubAgentCall {
  goal: string;
  complexity: TaskComplexity | undefined;
  cwd: string;
  skills: string[] | undefined;
  signal: AbortSignal;
}

/** The subset of the real options the mock records and schedules against. */
interface MockSubAgentOptions {
  goal: string;
  complexity: TaskComplexity | undefined;
  cwd: string;
  skills: string[] | undefined;
  signal: AbortSignal;
  callback: (result: unknown) => void;
  // The real option name; the real class re-exposes it as `onStatusReport`.
  onStatusChange: ((report: string) => void) | undefined;
}

/**
 * Recording state for the mocked `SubAgent`: every construction is appended
 * to `calls`, its options are kept under its goal, and each pending agent
 * registers its resolver in `resolvers` so a test decides when (and whether)
 * it completes. Created with `vi.hoisted` because `vi.mock` factories are
 * hoisted above top-level declarations and run during the import phase,
 * before this file's own statements execute.
 */
const subAgentMock: {
  calls: SubAgentCall[];
  options: Map<string, MockSubAgentOptions>;
  resolvers: Map<string, (result: unknown) => void>;
} = vi.hoisted(() => ({
  calls: [],
  options: new Map(),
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
        goal: options.goal,
        complexity: options.complexity,
        cwd: options.cwd,
        skills: options.skills,
        signal: options.signal,
      });
      subAgentMock.options.set(options.goal, options);
    }

    start(): void {
      const { options } = this;
      void new Promise<unknown>(resolve => {
        subAgentMock.resolvers.set(options.goal, resolve);
      }).then(options.callback);
    }
  },
}));

type Task = {
  name: string;
  goal: string;
  dependsOn?: string[];
  complexity?: TaskComplexity;
  skills?: string[];
};

type HandleResult = Awaited<ReturnType<typeof delegateTask.handle>>;

const channel = {
  notify: () => {},
  addInterceptor: () => {},
  channelId: 'test-channel',
} as unknown as NotifierChannel<ToolChannelParams>;

/** Yields to the macrotask queue so pending agent promises can settle. */
function tick(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0));
}

/**
 * Starts the batch on a fresh signal; the test keeps the agent so it can
 * assert against `agent.cwd` and friends.
 */
function run(
  agent: AgentBase,
  tasks: Task[],
  runChannel: NotifierChannel<ToolChannelParams> = channel,
  signal: AbortSignal = new AbortController().signal
): Promise<HandleResult> {
  return Promise.resolve(
    delegateTask.handle({
      input: { tasks },
      channel: runChannel,
      signal,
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
function getStartedGoals(): string[] {
  return subAgentMock.calls.map(call => call.goal);
}

/** The per-task results of a successful handle result. */
function unwrapResults(result: HandleResult): {
  taskName: string;
  taskResult: string;
  success: boolean;
}[] {
  if (!result.ok) throw new Error('expected a successful handle result');
  return result.data.data.results;
}

/** The DEFERRED_TASK emissions recorded so far, typed for assertions. */
function getDeferredEmissions(): Array<{
  id: string;
  deferredTasks: Record<string, DeferredTask>;
}> {
  return emitted.filter(
    message => message.type === MessageType.DEFERRED_TASK
  ) as Array<{ id: string; deferredTasks: Record<string, DeferredTask> }>;
}

const agent = createAgent('/virtual/cwd');

beforeEach(() => {
  subAgentMock.calls.length = 0;
  subAgentMock.options.clear();
  subAgentMock.resolvers.clear();
  emitted.length = 0;
});

describe('delegate_task scheduler', () => {
  it('runs independent tasks in a single concurrent wave', async () => {
    const pending = run(agent, [
      { name: 'a', goal: 'ga' },
      { name: 'b', goal: 'gb' },
    ]);
    await tick();

    // Both agents are constructed before either has completed.
    expect(new Set(getStartedGoals())).toEqual(new Set(['ga', 'gb']));

    complete('ga');
    complete('gb');
    const result = await pending;

    expect(unwrapResults(result).map(r => r.success)).toEqual([true, true]);
  });

  it('starts a dependent task only after its dependency succeeds', async () => {
    const pending = run(agent, [
      { name: 'a', goal: 'ga' },
      { name: 'b', goal: 'gb', dependsOn: ['a'] },
    ]);
    await tick();

    // Wave 1 is just 'a'; 'b' is held back by its dependency.
    expect(getStartedGoals()).toEqual(['ga']);

    complete('ga');
    await tick();
    expect(getStartedGoals()).toEqual(['ga', 'gb']);

    complete('gb');
    const result = await pending;
    expect(unwrapResults(result)).toEqual([
      { taskName: 'a', success: true, taskResult: 'done:ga' },
      { taskName: 'b', success: true, taskResult: 'done:gb' },
    ]);
  });

  it('skips a task whose dependency failed without running it', async () => {
    const pending = run(agent, [
      { name: 'a', goal: 'ga' },
      { name: 'b', goal: 'gb', dependsOn: ['a'] },
    ]);
    await tick();

    complete('ga', false);
    const result = await pending;

    // 'b' was never constructed, and is reported as a skip.
    expect(getStartedGoals()).toEqual(['ga']);
    const b = unwrapResults(result).find(r => r.taskName === 'b');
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

    complete('ga', false);
    const result = await pending;

    expect(getStartedGoals()).toEqual(['ga']);
    expect(unwrapResults(result).map(r => r.success)).toEqual([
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
    const results = unwrapResults(result);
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

    expect(getStartedGoals()).toEqual(['ga']);
    complete('ga');
    const result = await pending;
    expect(unwrapResults(result)[0]?.success).toBe(true);
  });

  it('returns results in input order regardless of completion order', async () => {
    const pending = run(agent, [
      { name: 'a', goal: 'ga' },
      { name: 'b', goal: 'gb' },
      { name: 'c', goal: 'gc' },
    ]);
    await tick();

    complete('gc');
    complete('ga');
    complete('gb');
    const result = await pending;

    expect(unwrapResults(result).map(r => r.taskName)).toEqual(['a', 'b', 'c']);
  });

  it("passes each task's complexity through to its agent", async () => {
    const pending = run(agent, [
      { name: 'a', goal: 'ga', complexity: TaskComplexity.SIMPLE },
    ]);
    await tick();

    expect(subAgentMock.calls[0]?.complexity).toBe(TaskComplexity.SIMPLE);
    expect(subAgentMock.calls[0]?.cwd).toBe(agent.cwd);
    complete('ga');
    await pending;
  });

  it("passes each task's skills through to its agent", async () => {
    const pending = run(agent, [
      { name: 'a', goal: 'ga', skills: ['tdd', 'git-behavior'] },
    ]);
    await tick();

    expect(subAgentMock.calls[0]?.skills).toEqual(['tdd', 'git-behavior']);
    complete('ga');
    await pending;
  });

  it('keeps the skills field through input validation', () => {
    const parsed = delegateTask.inputSchema.parse({
      tasks: [{ name: 'a', goal: 'ga', skills: ['tdd'] }],
    });

    expect(parsed.tasks[0]?.skills).toEqual(['tdd']);
  });

  it('relays a turn abort to every running sub-agent', async () => {
    const turnSignal = new AbortController();
    const pending = run(
      agent,
      [
        { name: 'a', goal: 'ga' },
        { name: 'b', goal: 'gb' },
      ],
      channel,
      turnSignal.signal
    );
    await tick();
    expect(new Set(getStartedGoals())).toEqual(new Set(['ga', 'gb']));

    // Ctrl+C while the wave is streaming: the sub-agents must see the abort
    // so they stop instead of streaming to completion.
    turnSignal.abort();

    expect(subAgentMock.calls.map(call => call.signal.aborted)).toEqual([
      true,
      true,
    ]);

    complete('ga');
    complete('gb');
    const result = await pending;
    expect(unwrapResults(result).map(r => r.success)).toEqual([true, true]);
  });
});

describe('delegate_task deferred-task reporting', () => {
  it('emits the whole execution under one deferred-task id, from pending through terminal statuses', async () => {
    const pending = run(agent, [
      { name: 'a', goal: 'ga' },
      { name: 'b', goal: 'gb' },
    ]);
    await tick();

    expect(new Set(getStartedGoals())).toEqual(new Set(['ga', 'gb']));

    // Mid-run: the first task agent reports its current activity.
    subAgentMock.options.get('ga')!.onStatusChange?.('reading files');

    complete('ga');
    complete('gb', false);
    await pending;

    const deferred = getDeferredEmissions();
    expect(deferred.length).toBeGreaterThan(0);

    // Every emission of this execution shares the row id derived from the
    // channel's channelId.
    expect(
      deferred.every(message => message.id === 'test-channel-deferred')
    ).toBe(true);

    // The first emission shows every task pending.
    expect(deferred[0]!.deferredTasks).toEqual({
      a: { goal: 'ga', status: DeferredTaskStatus.PENDING },
      b: { goal: 'gb', status: DeferredTaskStatus.PENDING },
    });

    // A later emission carries the reported activity while the task runs.
    const reported = deferred.find(
      message => message.deferredTasks['a']?.report === 'reading files'
    );
    expect(reported).toBeDefined();
    expect(reported!.deferredTasks['a']!.status).toBe(
      DeferredTaskStatus.RUNNING
    );

    // The final emission shows terminal statuses: success clears the stale
    // report, failure carries the error message.
    const last = deferred[deferred.length - 1]!;
    expect(last.deferredTasks['a']).toEqual({
      goal: 'ga',
      status: DeferredTaskStatus.SUCCEEDED,
    });
    expect(last.deferredTasks['b']).toEqual({
      goal: 'gb',
      status: DeferredTaskStatus.FAILED,
      report: 'fail:gb',
    });
  });
});

describe('delegate_task duplicate task names', () => {
  it('gives same-named tasks separate deferred rows whose statuses do not overwrite each other', async () => {
    const pending = run(agent, [
      { name: 'x', goal: 'gx1' },
      { name: 'x', goal: 'gx2' },
    ]);
    await tick();

    expect(new Set(getStartedGoals())).toEqual(new Set(['gx1', 'gx2']));

    // Mid-run: only the first agent reports its activity.
    subAgentMock.options.get('gx1')!.onStatusChange?.('reading files');

    complete('gx1');
    complete('gx2', false);
    const result = await pending;

    // Two distinct rows exist: the first occurrence keeps the plain name,
    // the second is disambiguated with an index suffix.
    const deferred = getDeferredEmissions();
    const first = deferred[0]!.deferredTasks;
    expect(Object.keys(first)).toEqual(['x', 'x #2']);
    const keyByGoal = new Map(
      Object.entries(first).map(([key, row]) => [row.goal, key])
    );
    const key1 = keyByGoal.get('gx1')!;
    const key2 = keyByGoal.get('gx2')!;

    // The first agent's report lands only on its own row.
    const reported = deferred.find(
      message => message.deferredTasks[key1]?.report === 'reading files'
    );
    expect(reported).toBeDefined();
    expect(reported!.deferredTasks[key1]!.status).toBe(
      DeferredTaskStatus.RUNNING
    );
    expect(reported!.deferredTasks[key2]!.report).toBeUndefined();

    // Each row gets its own terminal status: the failure must not overwrite
    // the success, and vice versa.
    const last = deferred[deferred.length - 1]!.deferredTasks;
    expect(last[key1]).toEqual({
      goal: 'gx1',
      status: DeferredTaskStatus.SUCCEEDED,
    });
    expect(last[key2]).toEqual({
      goal: 'gx2',
      status: DeferredTaskStatus.FAILED,
      report: 'fail:gx2',
    });

    // The returned results keep the original (identical) task names.
    expect(unwrapResults(result)).toEqual([
      { taskName: 'x', success: true, taskResult: 'done:gx1' },
      { taskName: 'x', success: false, taskResult: 'fail:gx2' },
    ]);
  });

  it('skips suffixes already claimed by a literally named task', async () => {
    const pending = run(agent, [
      { name: 'Foo #2', goal: 'g-literal' },
      { name: 'Foo', goal: 'g-first' },
      { name: 'Foo', goal: 'g-second' },
    ]);
    await tick();

    complete('g-literal');
    complete('g-first');
    complete('g-second');
    await pending;

    const first = getDeferredEmissions()[0]!.deferredTasks;
    // The duplicate "Foo" cannot take "Foo #2" (already a task's key), so it
    // increments to "Foo #3".
    expect(first['Foo #2']!.goal).toBe('g-literal');
    expect(first['Foo']!.goal).toBe('g-first');
    expect(first['Foo #3']!.goal).toBe('g-second');
  });
});

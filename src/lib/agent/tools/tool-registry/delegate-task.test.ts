// Enter through the store first: delegate-task -> tools/registry -> Agent ->
// state/index forms a cycle, and the store must be the module that kicks off
// that evaluation (as the app does), otherwise the registry sees a half-built
// delegate_task. Mirrors the note in state/agent-slice.test.ts.
import '../../../state/store';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TaskComplexity } from '../../inference';
import { mockAgent } from '../../../../__testutils__/mock-agent';
import { subAgentMock } from '../../../../__testutils__/mock-sub-agent';
import {
  complete,
  resultsOf,
  run,
  started,
  tick,
} from '../../../../__testutils__/delegate-task-fixtures';

// Control SubAgent from the test: record each construction and hand back a
// resolver so a test decides when (and whether) an agent succeeds. Mocking it
// also keeps the real inference/model chain out of these tests. The `vi.mock`
// call must stay here (mock paths resolve relative to the calling file); only
// its factory lives in the testutils module.
vi.mock('../../sub-agent', async () => {
  const { mockSubAgentModule } =
    await import('../../../../__testutils__/mock-sub-agent');
  return mockSubAgentModule();
});

const agent = mockAgent({ cwd: '/virtual/cwd' });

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

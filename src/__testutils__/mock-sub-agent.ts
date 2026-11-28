import { type TaskComplexity } from '../lib/agent/inference';

/** One recorded `SubAgent` construction, in arrival order. */
export interface SubAgentCall {
  name: string;
  complexity: TaskComplexity | undefined;
  cwd: string;
}

/**
 * Shared recording state for the mocked `SubAgent`: every construction is
 * appended to `calls`, and each pending agent registers its resolver in
 * `resolvers` so a test decides when (and whether) it completes. Mocking the
 * class also keeps the real inference/model chain out of these tests.
 *
 * No `vi.hoisted` is needed here: the mock factory reaches this module through
 * a dynamic `await import`, so it is evaluated — once, and cached — before the
 * test file's own static import resolves to the same instance.
 */
export const subAgentMock: {
  calls: SubAgentCall[];
  resolvers: Map<string, (result: unknown) => void>;
} = {
  calls: [],
  resolvers: new Map(),
};

/** The subset of the real options the mock records and schedules against. */
export interface MockSubAgentOptions {
  summary: string;
  goal: string;
  complexity: TaskComplexity | undefined;
  cwd: string;
  callback: (result: unknown) => void;
}

/**
 * Factory for the `vi.mock('../../sub-agent', ...)` replacement module. Keep
 * the `vi.mock` call itself in the test file (mock paths resolve relative to
 * the caller); only its factory is delegated here.
 */
export function mockSubAgentModule(): {
  SubAgent: new (options: MockSubAgentOptions) => unknown;
} {
  return {
    SubAgent: class {
      constructor(options: MockSubAgentOptions) {
        subAgentMock.calls.push({
          name: options.summary,
          complexity: options.complexity,
          cwd: options.cwd,
        });
        void new Promise<unknown>(resolve => {
          subAgentMock.resolvers.set(options.summary, resolve);
        }).then(options.callback);
      }
    },
  };
}

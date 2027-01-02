import { AgentEvents, type AgentInstance } from '@eccentric-agent/core';
import {
  mockAgent,
  mockAgentInstance,
} from '@eccentric-agent/core/__testutils__/agent-fixtures';
import { toDisposable, type DisposableFn } from '@eccentric-agent/utils';
import { useMockTTY } from '@eccentric-agent/utils/__testutils__/tty-fixtures';
import { render } from 'ink';
import { Provider } from 'react-redux';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from 'vitest';
import { makeStore } from '../state';
import { AgentProvider } from './agent-context';

function renderProvider(activeInstance: AgentInstance): DisposableFn {
  const inkInstance = render(
    <Provider store={makeStore()}>
      <AgentProvider activeInstance={activeInstance}>{null}</AgentProvider>
    </Provider>,
    {
      exitOnCtrlC: false,
      patchConsole: false,
      // CI sets CI=true, which makes ink default to non-interactive and buffer
      // frames instead of writing them to stdout.
      interactive: true,
    }
  );

  return toDisposable(() => inkInstance.unmount());
}

describe('AgentProvider', () => {
  let setTitle: MockInstance<(title: string) => void>;

  beforeEach(() => {
    setTitle = vi.spyOn(process, 'title', 'set').mockImplementation(() => {});
  });

  afterEach(() => {
    setTitle.mockRestore();
  });

  it(
    'names the process after the default session title on mount',
    { timeout: 20000 },
    () => {
      using _ = renderProvider(mockAgentInstance(mockAgent()));

      expect(setTitle).toHaveBeenCalledWith('Eca - New session');
    }
  );

  it(
    'renames the process when the agent emits a session title change',
    { timeout: 20000 },
    async () => {
      const agent = mockAgent();
      using _ = renderProvider(mockAgentInstance(agent));

      agent.emit(AgentEvents.SESSION_TITLE_CHANGE, 'Fix the flaky login test');

      await vi.waitFor(
        () => {
          expect(setTitle).toHaveBeenCalledWith(
            'Eca - Fix the flaky login test'
          );
        },
        { timeout: 10000 }
      );
    }
  );

  it(
    'stops renaming the process after the provider unmounts',
    { timeout: 20000 },
    () => {
      const agent = mockAgent();

      const unmount = renderProvider(mockAgentInstance(agent));
      unmount();

      agent.emit(AgentEvents.SESSION_TITLE_CHANGE, 'Renamed after unmount');

      expect(setTitle).toHaveBeenCalledTimes(1);
      expect(setTitle).toHaveBeenCalledWith('Eca - New session');
    }
  );

  it(
    'writes the OSC 0 title sequence to stdout when the agent emits a session title change',
    { timeout: 20000 },
    async () => {
      using write = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
      using _ = useMockTTY();

      const agent = mockAgent();
      using __ = renderProvider(mockAgentInstance(agent));

      agent.emit(AgentEvents.SESSION_TITLE_CHANGE, 'Fix the flaky test');

      await vi.waitFor(
        () => {
          expect(write).toHaveBeenCalledWith(
            '\x1b]0;Eca - Fix the flaky test\x07'
          );
        },
        { timeout: 10000 }
      );
    }
  );
});

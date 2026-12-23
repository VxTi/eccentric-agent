import type { Key } from 'ink';
import type { EventPayload, KeyPressEvent } from '../../events/types';
import { isKeyCombinationPressed } from '../../utils/key-combination';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'ink';
import { Provider } from 'react-redux';

vi.mock('@eccentric-agent/utils', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getChangedFiles: vi.fn(() =>
    Promise.resolve(['src/alpha.ts', 'src/beta.ts'])
  ),
  getTrackedFiles: vi.fn(() =>
    Promise.resolve(new Set(['src/alpha.ts', 'src/beta.ts']))
  ),
  getWorkingTreeDiff: vi.fn(() => Promise.resolve(diffText())),
  getCurrentBranch: vi.fn(() => Promise.resolve('main')),
  getGitInfo: vi.fn(() => Promise.resolve({ ignored: new Set<string>() })),
}));

// The global setup mocks the store for agent-graph tests; this screen needs
// the real one so the hook runs against actual Redux state.
vi.mock('../../state', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
}));

import { store } from '../../state';
import { AgentContext } from '../../context/agent-context';
import { ViewProvider } from '../../context/app-view-context';
import {
  createEventDispatcher,
  InputEventContext,
} from '../../context/input-event-context';
import { DiffScreen } from './diff-screen';

const TERMINAL_ROWS = 40;
const TERMINAL_COLUMNS = 120;
const ADDED_LINES_PER_FILE = 80;

function diffText(): string {
  const section = (filePath: string): string =>
    [
      `diff --git a/${filePath} b/${filePath}`,
      'index 1111111..2222222 100644',
      `--- a/${filePath}`,
      `+++ b/${filePath}`,
      `@@ -0,0 +1,${ADDED_LINES_PER_FILE} @@`,
      ...Array.from(
        { length: ADDED_LINES_PER_FILE },
        (_, index) => `+line ${index + 1} of ${filePath}`
      ),
    ].join('\n');

  return `${section('src/alpha.ts')}\n${section('src/beta.ts')}\n`;
}

interface FrameCapture {
  latest: () => string;
  history: () => string[];
  restore: () => void;
}

function captureFrames(): FrameCapture {
  const realWrite = process.stdout.write.bind(process.stdout);
  const stdout = process.stdout as unknown as {
    isTTY?: boolean;
    columns?: number;
    rows?: number;
  };
  const wasTTY = stdout.isTTY;
  if (!wasTTY) stdout.isTTY = true;
  stdout.columns = TERMINAL_COLUMNS;
  stdout.rows = TERMINAL_ROWS;

  let latest = '';
  const history: string[] = [];
  process.stdout.write = (chunk: unknown): boolean => {
    const text = typeof chunk === 'string' ? chunk : String(chunk);
    if (text.includes('\n') && text !== history[history.length - 1]) {
      latest = text.replace(/\u001b\[[0-9;?]*[a-zA-Z]/g, '');
      history.push(latest);
    }
    return true;
  };

  return {
    latest: () => latest,
    history: () => history,
    restore: () => {
      process.stdout.write = realWrite;
      if (!wasTTY) stdout.isTTY = wasTTY;
    },
  };
}

function frameLines(frame: string): string[] {
  return frame
    .split('\n')
    .map(line => line.replace(/\u001b\[[0-9;?]*[a-zA-Z]/g, ''));
}

function renderScreen(dispatcher: ReturnType<typeof createEventDispatcher>) {
  const capture = captureFrames();
  const agentStub = {
    agent: { cwd: process.cwd() },
    messages: [],
    submitMessage: () => undefined,
    reasoningEffort: 'medium',
    autoApprove: false,
    queuedMessageCount: 0,
    toggleAutoApprove: () => undefined,
  } as unknown as Parameters<typeof AgentContext.Provider>[0]['value'];

  const instance = render(
    <Provider store={store}>
      <InputEventContext.Provider value={{ subscribe: dispatcher.subscribe }}>
        <AgentContext.Provider value={agentStub}>
          <ViewProvider>
            <DiffScreen />
          </ViewProvider>
        </AgentContext.Provider>
      </InputEventContext.Provider>
    </Provider>,
    { exitOnCtrlC: false, patchConsole: false }
  );

  return {
    instance,
    frame: () => capture.latest(),
    history: () => capture.history(),
    done: () => {
      instance.unmount();
      capture.restore();
    },
  };
}

describe('DiffScreen', () => {
  // Mirrors the real dispatcher: `useInput` builds the key-press event with an
  // `isKeyCombinationPressed` bound to the char/key pair (see
  // `EventWrapperProvider`), so synthetic presses carry the same closure.
  function press(
    char: string,
    keyOverrides: Partial<Key> = {}
  ): EventPayload<KeyPressEvent> {
    const event: Pick<KeyPressEvent, 'type' | 'char' | 'key'> = {
      type: 'keypress',
      char,
      key: key(keyOverrides),
    };

    return {
      ...event,
      isKeyCombinationPressed: combinations =>
        [combinations]
          .flat()
          .some(combination => isKeyCombinationPressed(combination, event)),
    };
  }

  function key(overrides: Partial<Key> = {}): Key {
    return {
      upArrow: false,
      downArrow: false,
      leftArrow: false,
      rightArrow: false,
      pageDown: false,
      pageUp: false,
      return: false,
      escape: false,
      ctrl: false,
      shift: false,
      tab: false,
      backspace: false,
      delete: false,
      meta: false,
      ...overrides,
    } as Key;
  }

  async function waitForFrame(
    screen: ReturnType<typeof renderScreen>,
    predicate: (lines: string[]) => boolean,
    description: string
  ): Promise<string[]> {
    return vi.waitFor(
      () => {
        const lines = frameLines(screen.frame());
        if (!predicate(lines)) {
          throw new Error(
            `frame never showed ${description}\nLAST FRAME:\n${screen.frame()}`
          );
        }
        return lines;
      },
      { timeout: 5000, interval: 100 }
    );
  }

  /** Waits for the git diff to be loaded and the first file to be open. */
  async function waitForInitialFrame(
    screen: ReturnType<typeof renderScreen>
  ): Promise<string[]> {
    return waitForFrame(
      screen,
      lines =>
        lines.some(
          line => line.includes('alpha.ts') && line.includes('+ 80')
        ) && lines.some(line => line.includes('line 1 of src/alpha.ts')),
      'the loaded diff with src/alpha.ts open'
    );
  }

  async function dispatchPresses(
    dispatcher: ReturnType<typeof createEventDispatcher>,
    presses: ReturnType<typeof press>[],
    delayMs = 10
  ): Promise<void> {
    for (const event of presses) {
      dispatcher.dispatch(event);
      await new Promise(resolve => setTimeout(resolve, delayMs));
    }
  }

  it(
    'lists every changed file in the sidebar and marks the selected file',
    { timeout: 20000 },
    async () => {
      const dispatcher = createEventDispatcher();
      const screen = renderScreen(dispatcher);

      try {
        await waitForInitialFrame(screen);

        const lines = frameLines(screen.frame());
        // The selected row carries a selection marker next to its name.
        expect(
          lines.some(
            line => line.includes('❯') && line.includes('alpha.ts')
          )
        ).toBe(true);
        // Every changed file is listed, grouped under its directory.
        expect(lines.some(line => line.includes('└ src'))).toBe(true);
        expect(lines.some(line => line.includes('└ beta.ts'))).toBe(true);
      } finally {
        screen.done();
      }
    }
  );

  it(
    'opens the next file on down arrow and resets its scroll to the top',
    { timeout: 20000 },
    async () => {
      const dispatcher = createEventDispatcher();
      const screen = renderScreen(dispatcher);

      try {
        await waitForInitialFrame(screen);

        dispatcher.dispatch(press('', { downArrow: true }));

        const lines = await waitForFrame(
          screen,
          // The pane heading (not the sidebar row) is the switch signal: it
          // separates path and summary with two spaces.
          candidateLines =>
            candidateLines.some(line => line.includes('src/beta.ts  + 80')),
          'the src/beta.ts heading'
        );

        // The newly opened file starts at its first line…
        expect(lines.some(line => line.includes('line 1 of src/beta.ts'))).toBe(
          true
        );
        // …and the previous file's diff body is gone (alpha may still appear
        // in the sidebar list itself, so only body lines are asserted here).
        expect(
          lines.some(line => line.includes('line 1 of src/alpha.ts'))
        ).toBe(false);
      } finally {
        screen.done();
      }
    }
  );

  it(
    'wraps to the last file when pressing up arrow from the first file',
    { timeout: 20000 },
    async () => {
      const dispatcher = createEventDispatcher();
      const screen = renderScreen(dispatcher);

      try {
        await waitForInitialFrame(screen);

        dispatcher.dispatch(press('', { upArrow: true }));

        const lines = await waitForFrame(
          screen,
          // The pane heading (not the sidebar row) is the switch signal: it
          // separates path and summary with two spaces.
          candidateLines =>
            candidateLines.some(line => line.includes('src/beta.ts  + 80')),
          'the src/beta.ts heading'
        );

        expect(lines.some(line => line.includes('line 1 of src/beta.ts'))).toBe(
          true
        );
        expect(
          lines.some(line => line.includes('line 1 of src/alpha.ts'))
        ).toBe(false);
      } finally {
        screen.done();
      }
    }
  );

  it(
    'scrolls within the open file with j and back up with k',
    { timeout: 20000 },
    async () => {
      const dispatcher = createEventDispatcher();
      const screen = renderScreen(dispatcher);

      try {
        await waitForInitialFrame(screen);

        // Each press scrolls 5 lines; 5 presses put the viewport at scrollTop
        // 25, so line 40 is inside the ~33 visible lines of the 80-line file.
        await dispatchPresses(
          dispatcher,
          Array.from({ length: 5 }, () => press('j'))
        );

        await waitForFrame(
          screen,
          lines => lines.some(line => line.includes('line 40 of src/alpha.ts')),
          'line 40 of src/alpha.ts after scrolling down with j'
        );

        await dispatchPresses(
          dispatcher,
          Array.from({ length: 5 }, () => press('k'))
        );

        await waitForFrame(
          screen,
          lines => lines.some(line => line.includes('line 1 of src/alpha.ts')),
          'line 1 of src/alpha.ts after scrolling back up with k'
        );
      } finally {
        screen.done();
      }
    }
  );

  it(
    'renders only the visible lines of the open file',
    { timeout: 20000 },
    async () => {
      const dispatcher = createEventDispatcher();
      const screen = renderScreen(dispatcher);

      try {
        const initialLines = await waitForInitialFrame(screen);

        // Not scrolled: the far-off tail of the 80-line file is never on
        // screen, so it must not be rendered at all.
        expect(
          initialLines.some(line =>
            line.includes(`line ${ADDED_LINES_PER_FILE} of src/alpha.ts`)
          )
        ).toBe(false);

        // Scrolling to the tail of the open file brings its last line into
        // the viewport — and nothing from any other file.
        await dispatchPresses(
          dispatcher,
          Array.from({ length: 60 }, () => press('j'))
        );

        const scrolledLines = await waitForFrame(
          screen,
          lines =>
            lines.some(line =>
              line.includes(`line ${ADDED_LINES_PER_FILE} of src/alpha.ts`)
            ),
          `line ${ADDED_LINES_PER_FILE} of src/alpha.ts after scrolling to the tail`
        );
        expect(
          scrolledLines.some(line => line.includes('of src/beta.ts'))
        ).toBe(false);
      } finally {
        screen.done();
      }
    }
  );

  it(
    'keeps the footer hints visible for a large diff',
    { timeout: 20000 },
    async () => {
      const dispatcher = createEventDispatcher();
      const screen = renderScreen(dispatcher);

      try {
        await waitForInitialFrame(screen);

        const lines = frameLines(screen.frame());
        expect(lines.some(line => line.includes('↑↓ file'))).toBe(true);
        expect(lines.some(line => line.includes('j/k scroll'))).toBe(true);
        expect(lines.some(line => line.includes('esc or q close'))).toBe(true);
      } finally {
        screen.done();
      }
    }
  );

  it(
    'scrolls only within the selected file when the wheel turns in the diff pane',
    { timeout: 20000 },
    async () => {
      const dispatcher = createEventDispatcher();
      const screen = renderScreen(dispatcher);

      try {
        await waitForInitialFrame(screen);

        // Pointer into the diff pane area (right of the sidebar), then wheel
        // down well past the end of the open file.
        dispatcher.dispatch({
          type: 'mouse',
          kind: 'move',
          button: 0,
          x: 80,
          y: 20,
        });
        await new Promise(resolve => setTimeout(resolve, 50));
        for (let i = 0; i < 250; i++) {
          dispatcher.dispatch({ type: 'wheel', direction: -1, x: 80, y: 20 });
          await new Promise(resolve => setTimeout(resolve, 8));
        }

        // Wheeling lands on the tail of the open file…
        await waitForFrame(
          screen,
          lines =>
            lines.some(line =>
              line.includes(`line ${ADDED_LINES_PER_FILE} of src/alpha.ts`)
            ),
          `line ${ADDED_LINES_PER_FILE} of src/alpha.ts after wheeling to the tail`
        );
        // …and never spills into the next file's diff body.
        expect(
          frameLines(screen.frame()).some(line =>
            line.includes('of src/beta.ts')
          )
        ).toBe(false);
      } finally {
        screen.done();
      }
    }
  );
});

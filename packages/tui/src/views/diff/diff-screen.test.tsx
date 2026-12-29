import { describe, expect, it, vi } from 'vitest';
import { render } from 'ink';
import { Provider } from 'react-redux';
import {
  captureRenderedScreen,
  mockFrameCapture,
  toFrameLines,
  waitForFrame,
} from '../../__testutils__/frame-capture';
import {
  buildKeyPress,
  dispatchKeyPresses,
} from '../../__testutils__/key-press';
import { store } from '../../state';
import { AgentContext } from '../../context/agent-context';
import { ViewProvider } from '../../context/app-view-context';
import {
  createEventDispatcher,
  InputEventContext,
} from '../../context/input-event-context';
import { DiffScreen } from './diff-screen';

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

vi.unmock('../../state');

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

function renderScreen(dispatcher: ReturnType<typeof createEventDispatcher>) {
  const capture = mockFrameCapture({
    rows: TERMINAL_ROWS,
    columns: TERMINAL_COLUMNS,
  });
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
    // CI sets CI=true, which makes ink default to non-interactive and buffer
    // frames instead of writing them to stdout — nothing for the capture to see.
    { exitOnCtrlC: false, patchConsole: false, interactive: true }
  );

  return captureRenderedScreen(instance, capture);
}

describe('DiffScreen', () => {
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

  it(
    'lists every changed file in the sidebar and marks the selected file',
    { timeout: 20000 },
    async () => {
      const dispatcher = createEventDispatcher();
      const screen = renderScreen(dispatcher);

      try {
        await waitForInitialFrame(screen);

        // The sidebar tree and the diff pane render from the same state, but
        // under load the rows can land a frame after the diff body — wait for
        // them instead of asserting on the very frame that opened the file.
        await waitForFrame(
          screen,
          candidateLines =>
            candidateLines.some(
              line => line.includes('❯') && line.includes('alpha.ts')
            ) &&
            candidateLines.some(line => line.includes('└ src')) &&
            candidateLines.some(line => line.includes('└ beta.ts')),
          'the sidebar listing every changed file'
        );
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

        dispatcher.dispatch(buildKeyPress('', { downArrow: true }));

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

        dispatcher.dispatch(buildKeyPress('', { upArrow: true }));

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
        await dispatchKeyPresses(
          dispatcher,
          Array.from({ length: 5 }, () => buildKeyPress('j'))
        );

        await waitForFrame(
          screen,
          lines => lines.some(line => line.includes('line 40 of src/alpha.ts')),
          'line 40 of src/alpha.ts after scrolling down with j'
        );

        await dispatchKeyPresses(
          dispatcher,
          Array.from({ length: 5 }, () => buildKeyPress('k'))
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
        await dispatchKeyPresses(
          dispatcher,
          Array.from({ length: 60 }, () => buildKeyPress('j'))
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

        const lines = toFrameLines(screen.frame());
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
          toFrameLines(screen.frame()).some(line =>
            line.includes('of src/beta.ts')
          )
        ).toBe(false);
      } finally {
        screen.done();
      }
    }
  );
});

import type { DiffMessagePart } from '../../../lib/types/messages';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render } from 'ink';
import { Provider } from 'react-redux';

const diffLinesMock = vi.hoisted(() => vi.fn());

vi.mock(
  '../../terminal-markdown-renderer/markdown-renderer',
  async importOriginal => {
    const actual =
      await importOriginal<
        typeof import('../../terminal-markdown-renderer/markdown-renderer')
      >();
    diffLinesMock.mockImplementation(actual.diffLines);
    return { ...actual, diffLines: diffLinesMock };
  }
);

vi.mock('../../../lib/utils/git', () => ({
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
vi.mock('../../../lib/state', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
}));

import { store } from '../../../lib/state';
import { AgentContext } from '../../context/agent-context';
import { ViewProvider } from '../../context/app-view-context';
import {
  createEventDispatcher,
  InputEventContext,
} from '../../context/input-event-context';
import { makeDiffMessagePart } from '../../../lib/utils/message-utils';
import { cachedDiffBlock, DiffScreen } from './diff-screen';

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
  it(
    'renders file headings and scrolls to the tail',
    { timeout: 20000 },
    async () => {
      const dispatcher = createEventDispatcher();
      const screen = renderScreen(dispatcher);

      try {
        await vi.waitFor(
          () => {
            const lines = frameLines(screen.frame());
            // Only the first file's heading fits in the initial viewport.
            const headings = lines.filter(line =>
              line.trim().startsWith('src/alpha.ts')
            );
            if (headings.length !== 1) {
              const seen = screen.history();
              console.error(
                `FRAMES SEEN: ${seen.length}\nLAST FRAME:\n${screen.frame()}`
              );
            }
            expect(headings.length).toBe(1);
          },
          { timeout: 5000, interval: 200 }
        );

        const initialLines = frameLines(screen.frame());
        expect(
          initialLines.some(line => line.includes('line 1 of src/alpha.ts'))
        ).toBe(true);
        expect(
          initialLines.some(
            line => line.includes('src/alpha.ts') && line.includes('+80 −0')
          )
        ).toBe(true);

        // Pointer into the scroll area, then wheel down through the content.
        dispatcher.dispatch({
          type: 'mouse',
          kind: 'move',
          button: 0,
          x: 60,
          y: 20,
        });
        await new Promise(resolve => setTimeout(resolve, 50));
        for (let i = 0; i < 250; i++) {
          dispatcher.dispatch({ type: 'wheel', direction: -1, x: 60, y: 20 });
          await new Promise(resolve => setTimeout(resolve, 8));
        }

        await vi.waitFor(
          () => {
            const lines = frameLines(screen.frame());
            expect(
              lines.some(line =>
                line.includes(`line ${ADDED_LINES_PER_FILE} of src/beta.ts`)
              )
            ).toBe(true);
          },
          { timeout: 5000, interval: 100 }
        );
      } finally {
        screen.done();
      }
    }
  );
});

describe('cachedDiffBlock', () => {
  beforeEach(() => {
    diffLinesMock.mockClear();
  });

  function makePart(): DiffMessagePart {
    return makeDiffMessagePart('sample.ts', 'one\ntwo\n', 'one\nTWO\n');
  }

  it('renders a part once per width and reuses the block afterwards', () => {
    const part = makePart();

    const first = cachedDiffBlock(part, 80);
    const second = cachedDiffBlock(part, 80);

    expect(second).toBe(first);
    expect(diffLinesMock).toHaveBeenCalledTimes(1);
    expect(diffLinesMock).toHaveBeenCalledWith(part, 80);
  });

  it('recomputes when the width differs', () => {
    const part = makePart();

    cachedDiffBlock(part, 80);
    cachedDiffBlock(part, 100);

    expect(diffLinesMock).toHaveBeenCalledTimes(2);
  });

  it('keys parts independently by identity', () => {
    cachedDiffBlock(makePart(), 80);
    cachedDiffBlock(makePart(), 80);

    expect(diffLinesMock).toHaveBeenCalledTimes(2);
  });
});

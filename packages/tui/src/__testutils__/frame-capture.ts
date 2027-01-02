import type { Fn } from '@eccentric-agent/utils';
import type { Instance } from 'ink';
import { expect, vi } from 'vitest';

const DEFAULT_ROWS = 40;
const DEFAULT_COLUMNS = 120;

export interface FrameCaptureOptions {
  rows: number;
  columns: number;
}

export interface FrameCapture {
  latest: () => string;
  history: () => string[];
  restore: () => void;
}

export function mockFrameCapture(
  updates: Partial<FrameCaptureOptions> = {}
): FrameCapture {
  const { rows, columns } = {
    rows: DEFAULT_ROWS,
    columns: DEFAULT_COLUMNS,
    ...updates,
  };
  // Captured through a structural alias, and without `.bind`: rebinding on
  // every capture/restore round-trip would stack bound wrappers and break
  // referential identity of the restored write.
  const stdout = process.stdout as unknown as {
    isTTY?: boolean;
    columns?: number;
    rows?: number;
    write: (chunk: unknown) => boolean;
  };
  const realWrite = stdout.write;
  const wasTTY = stdout.isTTY;
  if (!wasTTY) stdout.isTTY = true;
  stdout.columns = columns;
  stdout.rows = rows;

  let latest = '';
  const history: string[] = [];
  stdout.write = (chunk: unknown): boolean => {
    const text = typeof chunk === 'string' ? chunk : String(chunk);
    if (!text.includes('\n')) return true;
    // Strip ANSI escapes and the trailing newline up front so duplicate
    // detection compares canonical frames, not raw chunks.
    const frame = stripAnsiEscapes(text).replace(/\n$/, '');
    if (frame !== history[history.length - 1]) {
      latest = frame;
      history.push(frame);
    }
    return true;
  };

  return {
    latest: () => latest,
    history: () => history,
    restore: () => {
      stdout.write = realWrite;
      if (!wasTTY) stdout.isTTY = wasTTY;
    },
  };
}

// utils' `stripAnsi` only strips SGR (`m`) sequences; ink frames also carry
// cursor-movement and mode-switch escapes (`2J`, `?25l`), so strip wider here.
const ANSI_ESCAPE = /\u001b\[[0-9;?]*[a-zA-Z]/g;

function stripAnsiEscapes(text: string): string {
  return text.replace(ANSI_ESCAPE, '');
}

export function toFrameLines(frame: string): string[] {
  // Drop the trailing newline so a frame ending in `\n` does not yield a
  // spurious empty last line.
  return frame.replace(/\n$/, '').split('\n').map(stripAnsiEscapes);
}

export interface FrameScreen {
  frame: () => string;
}

export async function waitForFrame(
  screen: FrameScreen,
  matchesFrame: (lines: string[]) => boolean,
  description: string,
  options: { timeout?: number } = {}
): Promise<string[]> {
  // The default headroom covers single-render waits: CI runs three packages'
  // suites concurrently on a 2-core runner, and starved timers must not fail a
  // healthy screen. Multi-render waits (eased glides commit a frame per tick)
  // need proportionally more and pass an explicit timeout.
  const { timeout = 10000 } = options;

  return vi.waitFor(
    () => {
      const lines = toFrameLines(screen.frame());
      expect.assert(
        matchesFrame(lines),
        `frame never showed ${description}\nLAST FRAME:\n${screen.frame()}`
      );

      return lines;
    },
    { timeout, interval: 100 }
  );
}

export interface RenderedScreen {
  instance: Instance;
  frame: () => string;
  history: () => string[];
  [Symbol.dispose]: Fn;
}

export function captureRenderedScreen(
  instance: Instance,
  capture: FrameCapture
): RenderedScreen {
  return {
    instance,
    frame: () => capture.latest(),
    history: () => capture.history(),
    [Symbol.dispose]: (): void => {
      instance.unmount();
      capture.restore();
    },
  };
}

import { hasArrayLength, isNil, isNonEmptyString, isNotNil } from '@vxti/typed';
import { execFile } from 'node:child_process';
import { readFile, unlink } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { v7 } from 'uuid';
import { type Optional, optional } from '@eccentric-agent/common';
import { Result, extractErrorMessage } from '@eccentric-agent/common';

const COMMAND_TIMEOUT_MS = 30_000;

export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WindowInfo {
  pid: number;
  processName?: string;
  windowId?: string;
  bounds: WindowBounds;
}

/**
 * What was captured, as the model sees it: which capture path was taken
 * (`window` vs. the whole `screen`), the pid/process name when one was
 * targeted, and a `note` explaining a fallback (e.g. the process had no
 * visible window) or other platform/tooling details.
 */
export interface CaptureOutcome {
  mode: 'window' | 'screen';
  pid?: number;
  processName?: string;
  note?: string;
}

export interface CaptureResult {
  outcome: CaptureOutcome;
  image: Buffer;
}

export type CaptureTarget =
  | { kind: 'pid'; pid: number }
  | { kind: 'name'; name: string }
  | { kind: 'screen' };

type ProcessTarget = Exclude<CaptureTarget, { kind: 'screen' }>;

export interface CaptureCommand {
  command: string;
  args: string[];
}

export abstract class ScreenCapturer {
  abstract windowListCommand(): CaptureCommand;

  /**
   * Whole-screen tools in priority order; the first one that succeeds wins.
   */
  abstract wholeScreenCommands(tempFilePath: string): CaptureCommand[];

  abstract windowRegionCommand(
    window: WindowInfo,
    tempFilePath: string
  ): Result<CaptureCommand, string>;

  /**
   * Enumerates the currently visible top-level windows into `WindowInfo`
   * entries.
   */
  async listWindows(): Promise<Result<WindowInfo[], string>> {
    const listing = await runCapture(this.windowListCommand());
    if (!listing.ok) return Result.Error(listing.error);

    return Result.Ok(parseWindowLines(listing.data));
  }

  /**
   * The matching window when a process is targeted, with a whole-screen
   * fallback when the target cannot be resolved or its capture fails; the
   * whole screen when the target is the screen itself.
   */
  async capture(target: CaptureTarget): Promise<Result<CaptureResult, string>> {
    const tempFilePath = buildTempFilePath();

    try {
      return target.kind === 'screen'
        ? await this.captureWholeScreen(tempFilePath, { mode: 'screen' })
        : await this.captureProcessWindow(target, tempFilePath);
    } finally {
      await unlinkBestEffort(tempFilePath);
    }
  }

  private async captureProcessWindow(
    target: ProcessTarget,
    tempFilePath: string
  ): Promise<Result<CaptureResult, string>> {
    const listing = await this.listWindows();
    if (!listing.ok) {
      return this.captureWholeScreenWithFallback(
        tempFilePath,
        target,
        listingFailureReason(target, listing.error)
      );
    }

    const targetWindow = findTargetWindow(target, listing.data);
    if (!targetWindow.hasValue()) {
      return this.captureWholeScreenWithFallback(
        tempFilePath,
        target,
        noWindowReason(target)
      );
    }
    const window = targetWindow.value();

    const capture = await this.captureWindowRegion(window, tempFilePath);
    if (!capture.ok) {
      return this.captureWholeScreenWithFallback(
        tempFilePath,
        target,
        captureFailureReason(target, capture.error)
      );
    }

    return readCapturedImage(windowOutcome(target, window), tempFilePath);
  }

  private captureWholeScreenWithFallback(
    tempFilePath: string,
    target: ProcessTarget,
    reason: string
  ): Promise<Result<CaptureResult, string>> {
    return this.captureWholeScreen(tempFilePath, {
      mode: 'screen',
      ...fallbackIdentity(target),
      note: windowFallbackNote(target, reason),
    });
  }

  private async captureWholeScreen(
    tempFilePath: string,
    outcome: CaptureOutcome
  ): Promise<Result<CaptureResult, string>> {
    const failures: string[] = [];
    for (const command of this.wholeScreenCommands(tempFilePath)) {
      const capture = await runCaptureToFile(command);
      if (capture.ok) return readCapturedImage(outcome, tempFilePath);

      failures.push(capture.error);
    }

    return Result.Error(`Screen capture failed: ${failures.join('; ')}`);
  }

  private async captureWindowRegion(
    window: WindowInfo,
    tempFilePath: string
  ): Promise<Result<void, string>> {
    const command = this.windowRegionCommand(window, tempFilePath);
    if (!command.ok) return Result.Error(command.error);

    return runCaptureToFile(command.data);
  }
}

export function buildTempFilePath(): string {
  return path.join(os.tmpdir(), `eccentric-screen-capture-${v7()}.png`);
}

async function readCapturedImage(
  outcome: CaptureOutcome,
  tempFilePath: string
): Promise<Result<CaptureResult, string>> {
  try {
    const image = Buffer.from(await readFile(tempFilePath));
    return Result.Ok({ outcome, image });
  } catch (error) {
    const message = extractErrorMessage(error);
    return Result.Error(
      `Screen capture succeeded but the image could not be read: ${message}`
    );
  }
}

async function runCaptureToFile(
  command: CaptureCommand
): Promise<Result<void, string>> {
  const capture = await runCapture(command);
  return capture.ok ? Result.Ok(undefined) : Result.Error(capture.error);
}

function runCapture(capture: CaptureCommand): Promise<Result<string, string>> {
  return new Promise(resolve => {
    execFile(
      capture.command,
      capture.args,
      { timeout: COMMAND_TIMEOUT_MS, windowsHide: true },
      (error, stdout) => {
        if (error !== null) {
          resolve(Result.Error(describeCommandFailure(capture.command, error)));
          return;
        }
        resolve(Result.Ok(stdout));
      }
    );
  });
}

function isErrnoException(error: unknown): error is NodeJS.ErrnoException {
  return (
    error instanceof Error && 'code' in error && typeof error.code === 'string'
  );
}

function describeCommandFailure(command: string, error: unknown): string {
  const message = extractErrorMessage(error);

  if (isErrnoException(error) && error.code === 'ENOENT') {
    return `'${command}' is not available on this system (not found on PATH).`;
  }

  return `'${command}' failed: ${message}`;
}

async function unlinkBestEffort(tempFilePath: string): Promise<void> {
  try {
    await unlink(tempFilePath);
  } catch {
    // Best-effort cleanup: the capture may never have created the file.
  }
}

function parseWindowLines(stdout: string): WindowInfo[] {
  return stdout
    .split(/\r?\n/)
    .map(parseWindowLine)
    .filter((window): window is WindowInfo => isNotNil(window));
}

function parseWindowLine(line: string): WindowInfo | undefined {
  const columns = line.split('\t');
  if (!hasArrayLength(columns, 7)) return undefined;

  const [
    pidColumn,
    processNameColumn,
    windowIdColumn,
    xColumn,
    yColumn,
    widthColumn,
    heightColumn,
  ] = columns;

  const pid = parseIntegerColumn(pidColumn);
  if (isNil(pid) || pid <= 0) return undefined;

  const x = parseIntegerColumn(xColumn);
  const y = parseIntegerColumn(yColumn);
  const width = parseIntegerColumn(widthColumn);
  const height = parseIntegerColumn(heightColumn);
  if (isNil(x) || isNil(y) || isNil(width) || isNil(height)) {
    return undefined;
  }
  if (width <= 0 || height <= 0) return undefined;

  return {
    pid,
    processName: isNonEmptyString(processNameColumn)
      ? processNameColumn
      : undefined,
    windowId: isNonEmptyString(windowIdColumn) ? windowIdColumn : undefined,
    bounds: { x, y, width, height },
  };
}

function parseIntegerColumn(column: string): number | undefined {
  if (!/^-?\d+$/.test(column)) return undefined;

  const value = Number(column);
  return Number.isSafeInteger(value) ? value : undefined;
}

function matchesTarget(target: ProcessTarget, window: WindowInfo): boolean {
  if (target.kind === 'pid') return window.pid === target.pid;

  return (
    isNotNil(window.processName) &&
    window.processName.toLowerCase() === target.name.toLowerCase()
  );
}

function findTargetWindow(
  target: ProcessTarget,
  windows: WindowInfo[]
): Optional<WindowInfo> {
  return optional(windows.find(window => matchesTarget(target, window)));
}

function noWindowReason(target: ProcessTarget): string {
  return target.kind === 'pid'
    ? `PID ${target.pid} had no visible window.`
    : `Process '${target.name}' had no visible window.`;
}

function listingFailureReason(target: ProcessTarget, error: string): string {
  return `${noWindowReason(target)} (Listing windows failed: ${error}.)`;
}

function describeTarget(target: ProcessTarget): string {
  return target.kind === 'pid' ? String(target.pid) : `'${target.name}'`;
}

function captureFailureReason(target: ProcessTarget, error: string): string {
  return `Capturing the window of process ${describeTarget(target)} failed: ${error}.`;
}

function windowFallbackNote(target: ProcessTarget, reason: string): string {
  return `${reason} Captured the entire screen instead of the window of process ${describeTarget(target)}.`;
}

function fallbackIdentity(target: ProcessTarget): {
  pid?: number;
  processName?: string;
} {
  return target.kind === 'pid'
    ? { pid: target.pid }
    : { processName: target.name };
}

function windowOutcome(
  target: ProcessTarget,
  window: WindowInfo
): CaptureOutcome {
  return target.kind === 'pid'
    ? { mode: 'window', pid: target.pid }
    : { mode: 'window', pid: window.pid, processName: target.name };
}

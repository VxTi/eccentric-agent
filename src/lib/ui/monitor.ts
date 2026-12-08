import { isNil, isNonEmptyString, isNotNil, type Nullable } from '@vxti/typed';
import { execFile } from 'node:child_process';
import { readFile, unlink } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { v7 } from 'uuid';
import { Result, extractErrorMessage } from '@/utils';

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

type MonitorTarget =
  | { kind: 'pid'; pid: number }
  | { kind: 'name'; name: string }
  | { kind: 'screen' };

type TargetedMonitor = Exclude<MonitorTarget, { kind: 'screen' }>;

interface CaptureCommand {
  command: string;
  args: string[];
}

export class Monitor {
  private readonly target: MonitorTarget;

  private constructor(target: MonitorTarget) {
    this.target = target;
  }

  static fromPid(pid: number): Monitor {
    return new Monitor({ kind: 'pid', pid });
  }

  static fromName(name: string): Monitor {
    return new Monitor({ kind: 'name', name });
  }

  static forScreen(): Monitor {
    return new Monitor({ kind: 'screen' });
  }

  /**
   * Enumerates the currently visible top-level windows of the platform into
   * `WindowInfo` entries.
   */
  async getWindows(): Promise<Result<WindowInfo[], string>> {
    const unsupported = this.maybeMakeUnsupportedError();
    if (isNotNil(unsupported)) return Result.Error(unsupported);

    const listing = await runCapture(windowListCommandFor(process.platform));
    if (!listing.ok) return Result.Error(listing.error);

    return Result.Ok(parseWindowLines(listing.data));
  }

  /**
   * The bounds of the first window matching this monitor's target; a
   * screen-targeted monitor has no window dimensions.
   */
  async getDimensions(): Promise<Result<WindowBounds, string>> {
    const unsupported = this.maybeMakeUnsupportedError();
    if (isNotNil(unsupported)) return Result.Error(unsupported);

    const target = this.target;
    if (target.kind === 'screen') {
      return Result.Error(
        'A screen-targeted monitor has no window dimensions.'
      );
    }

    const listing = await this.getWindows();
    if (!listing.ok) return Result.Error(listing.error);

    const window = findTargetWindow(target, listing.data);
    if (isNil(window)) return Result.Error(noWindowReason(target));

    return Result.Ok(window.bounds);
  }

  /**
   * Captures this monitor's target: the matching window when one is
   * targeted, with a whole-screen fallback when the target cannot be
   * resolved or its capture fails; the whole screen when the monitor targets
   * the screen itself.
   */
  async captureWindow(): Promise<Result<CaptureResult, string>> {
    const unsupported = this.maybeMakeUnsupportedError();
    if (isNotNil(unsupported)) return Result.Error(unsupported);

    const tempFilePath = buildTempFilePath();

    try {
      return this.target.kind === 'screen'
        ? await this.captureWholeScreen(tempFilePath)
        : await this.captureProcessWindow(tempFilePath);
    } finally {
      await unlinkBestEffort(tempFilePath);
    }
  }

  private maybeMakeUnsupportedError(): Nullable<string> {
    const platform = process.platform;
    return isSupportedPlatform(platform)
      ? undefined
      : unsupportedPlatformMessage(platform);
  }

  private async captureWholeScreen(
    tempFilePath: string,
    fallback: CaptureOutcome = { mode: 'screen' }
  ): Promise<Result<CaptureResult, string>> {
    const captured = await this.captureWholeScreenToFile(tempFilePath);
    if (!captured.ok) return Result.Error(captured.error);

    return this.readImage(fallback, tempFilePath);
  }

  private async captureWholeScreenToFile(
    tempFilePath: string
  ): Promise<Result<void, string>> {
    switch (process.platform) {
      case 'darwin':
        return runWholeScreenCommand(darwinWholeScreenCapture(tempFilePath));
      case 'win32':
        return runWholeScreenCommand(windowsWholeScreenCapture(tempFilePath));
      case 'linux':
        return wholeScreenWithLinuxCandidates(tempFilePath);
      default:
        return Result.Error(unsupportedPlatformMessage(process.platform));
    }
  }

  private async captureProcessWindow(
    tempFilePath: string
  ): Promise<Result<CaptureResult, string>> {
    const target = this.target;
    if (target.kind === 'screen') {
      return this.captureWholeScreen(tempFilePath);
    }

    const listing = await this.getWindows();

    if (!listing.ok) {
      return this.captureWholeScreenWithFallback(
        tempFilePath,
        target,
        listingFailureReason(target, listing.error)
      );
    }

    const window = findTargetWindow(target, listing.data);

    if (isNil(window)) {
      return this.captureWholeScreenWithFallback(
        tempFilePath,
        target,
        noWindowReason(target)
      );
    }

    const capture = await this.captureWindowRegion(window, tempFilePath);

    if (!capture.ok) {
      return this.captureWholeScreenWithFallback(
        tempFilePath,
        target,
        captureFailureReason(target, capture.error)
      );
    }

    return this.readImage(windowOutcome(target, window), tempFilePath);
  }

  private captureWholeScreenWithFallback(
    tempFilePath: string,
    target: TargetedMonitor,
    reason: string
  ): Promise<Result<CaptureResult, string>> {
    return this.captureWholeScreen(tempFilePath, {
      mode: 'screen',
      ...fallbackIdentity(target),
      note: windowFallbackNote(target, reason),
    });
  }

  private async captureWindowRegion(
    window: WindowInfo,
    tempFilePath: string
  ): Promise<Result<void, string>> {
    switch (process.platform) {
      case 'darwin': {
        const capture = await runCapture(
          darwinRegionCapture(window.bounds, tempFilePath)
        );
        return capture.ok ? Result.Ok(undefined) : Result.Error(capture.error);
      }
      case 'win32': {
        const capture = await runCapture(
          windowsRegionCapture(window.bounds, tempFilePath)
        );
        return capture.ok ? Result.Ok(undefined) : Result.Error(capture.error);
      }
      case 'linux': {
        if (isNil(window.windowId)) {
          return Result.Error('the window has no X11 window id');
        }
        const capture = await runCapture(
          linuxWindowCapture(window.windowId, tempFilePath)
        );
        return capture.ok ? Result.Ok(undefined) : Result.Error(capture.error);
      }
      default:
        return Result.Error(unsupportedPlatformMessage(process.platform));
    }
  }

  private async readImage(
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
}

const COMMAND_TIMEOUT_MS = 30_000;

const SCREEN_WINDOW_SOURCE = [
  'using System;',
  'using System.Runtime.InteropServices;',
  'public class ScreenCaptureWindow {',
  '  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);',
  '  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);',
  '  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);',
  '  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);',
  '  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);',
  '  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }',
  '}',
].join('\n');

export function darwinWholeScreenCapture(tempFilePath: string): CaptureCommand {
  return { command: 'screencapture', args: ['-x', tempFilePath] };
}

/**
 * AppleScript that enumerates the visible application processes and prints
 * one line per front window as
 * `pid<TAB>processName<TAB>windowId<TAB>x<TAB>y<TAB>width<TAB>height`
 * (position is the window's top-left in points, windowId stays empty).
 * Per-process window access is wrapped in try so processes without windows
 * are skipped.
 */
export function darwinWindowListCommand(): CaptureCommand {
  return {
    command: 'osascript',
    args: ['-e', darwinWindowListScript()],
  };
}

function darwinWindowListScript(): string {
  return [
    'tell application "System Events"',
    '\tset output to ""',
    '\trepeat with p in (application processes whose visible is true)',
    '\t\ttry',
    '\t\t\tset processId to unix id of p',
    '\t\t\tset processName to name of p',
    '\t\t\ttell p',
    '\t\t\t\tset windowPosition to position of front window',
    '\t\t\t\tset windowSize to size of front window',
    '\t\t\tend tell',
    '\t\t\tset output to output & (processId as text) & tab & processName & tab & tab & (item 1 of windowPosition) & tab & (item 2 of windowPosition) & tab & (item 1 of windowSize) & tab & (item 2 of windowSize) & linefeed',
    '\t\tend try',
    '\tend repeat',
    '\treturn output',
    'end tell',
  ].join('\n');
}

export function darwinRegionCapture(
  bounds: WindowBounds,
  tempFilePath: string
): CaptureCommand {
  const region = `${bounds.x},${bounds.y},${bounds.width},${bounds.height}`;
  return {
    command: 'screencapture',
    args: [`-R${region}`, '-x', tempFilePath],
  };
}

export function windowsWholeScreenCapture(
  tempFilePath: string
): CaptureCommand {
  return {
    command: 'powershell.exe',
    args: [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      windowsWholeScreenScript(tempFilePath),
    ],
  };
}

/**
 * Enumerates all visible top-level windows via EnumWindows and prints one
 * line per window as
 * `pid<TAB>processName<TAB>windowId<TAB>x<TAB>y<TAB>width<TAB>height`
 * (process names come from a Get-Process map, windowId stays empty).
 */
export function windowsWindowListCommand(): CaptureCommand {
  return {
    command: 'powershell.exe',
    args: [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      windowsWindowListScript(),
    ],
  };
}

export function windowsRegionCapture(
  bounds: WindowBounds,
  tempFilePath: string
): CaptureCommand {
  return {
    command: 'powershell.exe',
    args: [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      windowsRegionScript(bounds, tempFilePath),
    ],
  };
}

function windowsAddTypeHelper(): string {
  return `Add-Type @'
${SCREEN_WINDOW_SOURCE}
'@`;
}

function windowsWholeScreenScript(tempFilePath: string): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.Drawing',
    'Add-Type -AssemblyName System.Windows.Forms',
    '$bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen',
    '$bitmap = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height',
    '$graphics = [System.Drawing.Graphics]::FromImage($bitmap)',
    '$graphics.CopyFromScreen($bounds.X, $bounds.Y, 0, 0, $bitmap.Size)',
    `$bitmap.Save('${tempFilePath}', [System.Drawing.Imaging.ImageFormat]::Png)`,
    "Write-Output 'OK'",
  ].join('\n');
}

function windowsWindowListScript(): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    windowsAddTypeHelper(),
    '$names = @{}',
    'Get-Process | ForEach-Object { $names[[int]$_.Id] = $_.ProcessName }',
    '$lines = New-Object System.Collections.Generic.List[string]',
    '[ScreenCaptureWindow+EnumWindows]$callback = {',
    '  param($hWnd, $lParam)',
    '  $ownerPid = [uint32]0',
    '  [ScreenCaptureWindow]::GetWindowThreadProcessId($hWnd, [ref]$ownerPid) | Out-Null',
    '  if ([ScreenCaptureWindow]::IsWindowVisible($hWnd)) {',
    '    $rect = New-Object ScreenCaptureWindow+RECT',
    '    [ScreenCaptureWindow]::GetWindowRect($hWnd, [ref]$rect) | Out-Null',
    '    $width = $rect.Right - $rect.Left',
    '    $height = $rect.Bottom - $rect.Top',
    '    if ($width -gt 0 -and $height -gt 0) {',
    '      $lines.Add(([string]$ownerPid) + "`t" + $names[[int]$ownerPid] + "`t" + "`t" + $rect.Left + "`t" + $rect.Top + "`t" + $width + "`t" + $height)',
    '    }',
    '  }',
    '  return $true',
    '}',
    '[ScreenCaptureWindow]::EnumWindows($callback, [IntPtr]::Zero) | Out-Null',
    '$lines | ForEach-Object { Write-Output $_ }',
  ].join('\n');
}

function windowsRegionScript(
  bounds: WindowBounds,
  tempFilePath: string
): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.Drawing',
    'Add-Type -AssemblyName System.Windows.Forms',
    `$bitmap = New-Object System.Drawing.Bitmap ${bounds.width}, ${bounds.height}`,
    '$graphics = [System.Drawing.Graphics]::FromImage($bitmap)',
    `$graphics.CopyFromScreen(${bounds.x}, ${bounds.y}, 0, 0, $bitmap.Size)`,
    `$bitmap.Save('${tempFilePath}', [System.Drawing.Imaging.ImageFormat]::Png)`,
    "Write-Output 'OK'",
  ].join('\n');
}

/**
 * Whole-screen tools to try in priority order on Linux.
 */
export function linuxWholeScreenCandidates(
  tempFilePath: string
): CaptureCommand[] {
  return [
    { command: 'gnome-screenshot', args: ['-f', tempFilePath] },
    { command: 'scrot', args: [tempFilePath] },
    { command: 'import', args: ['-window', 'root', tempFilePath] },
  ];
}

/**
 * Enumerates visible top-level windows on Linux via xdotool and prints one
 * line per window as
 * `pid<TAB>processName<TAB>windowId<TAB>x<TAB>y<TAB>width<TAB>height`
 * (hex window id, kept for `import -window`). Requires X11 and may not work
 * under Wayland.
 */
export function linuxWindowListCommand(): CaptureCommand {
  return { command: 'sh', args: ['-c', linuxWindowListScript()] };
}

function linuxWindowListScript(): string {
  return [
    "xdotool search --onlyvisible --name '' | while read -r windowId; do",
    '  pid=$(xdotool getwindowpid "$windowId" 2>/dev/null) || continue',
    '  geometry=$(xdotool getwindowgeometry --shell "$windowId" 2>/dev/null) || continue',
    '  unset X Y WIDTH HEIGHT',
    '  eval "$geometry"',
    '  [ -n "$X" ] && [ -n "$Y" ] && [ -n "$WIDTH" ] && [ -n "$HEIGHT" ] || continue',
    '  name=$(ps -p "$pid" -o comm= 2>/dev/null)',
    '  printf \'%s\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\n\' "$pid" "$name" "$windowId" "$X" "$Y" "$WIDTH" "$HEIGHT"',
    'done',
  ].join('\n');
}

export function linuxWindowCapture(
  windowId: string,
  tempFilePath: string
): CaptureCommand {
  return { command: 'import', args: ['-window', windowId, tempFilePath] };
}

export function buildTempFilePath(): string {
  return path.join(os.tmpdir(), `eccentric-screen-capture-${v7()}.png`);
}

function runCapture(capture: CaptureCommand): Promise<Result<string, string>> {
  return new Promise(resolve => {
    execFile(
      capture.command,
      [...capture.args],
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

/**
 * Runs a single whole-screen capture command, wrapping its failure with the
 * standard 'Screen capture failed' prefix used for the darwin/win32 tools.
 */
async function runWholeScreenCommand(
  command: CaptureCommand
): Promise<Result<void, string>> {
  const capture = await runCapture(command);
  return capture.ok
    ? Result.Ok(undefined)
    : Result.Error(`Screen capture failed: ${capture.error}`);
}

/**
 * Tries the Linux whole-screen tools in priority order; reports the failure
 * of every candidate when none of them work so nothing is swallowed.
 */
async function wholeScreenWithLinuxCandidates(
  tempFilePath: string
): Promise<Result<void, string>> {
  const failures: string[] = [];
  for (const candidate of linuxWholeScreenCandidates(tempFilePath)) {
    const capture = await runCapture(candidate);

    if (capture.ok) return Result.Ok(undefined);

    failures.push(capture.error);
  }

  return Result.Error(
    `Screen capture failed; none of the tried tools worked — ${failures.join('; ')}`
  );
}

function unsupportedPlatformMessage(platform: NodeJS.Platform): string {
  return `Screen capture is not supported on this platform (${platform}).`;
}

function isSupportedPlatform(platform: NodeJS.Platform): boolean {
  return platform === 'darwin' || platform === 'win32' || platform === 'linux';
}

function windowListCommandFor(platform: NodeJS.Platform): CaptureCommand {
  if (platform === 'darwin') return darwinWindowListCommand();
  if (platform === 'win32') return windowsWindowListCommand();
  return linuxWindowListCommand();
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
    .split('\n')
    .map(line => line.replace(/\r$/, ''))
    .map(parseWindowLine)
    .filter((window): window is WindowInfo => isNotNil(window));
}

function parseWindowLine(line: string): WindowInfo | undefined {
  const columns = line.split('\t');
  if (columns.length !== 7) return undefined;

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

function parseIntegerColumn(column: string | undefined): number | undefined {
  if (isNil(column) || !/^-?\d+$/.test(column)) return undefined;

  const value = Number(column);
  return Number.isSafeInteger(value) ? value : undefined;
}

function matchesTarget(target: TargetedMonitor, window: WindowInfo): boolean {
  if (target.kind === 'pid') return window.pid === target.pid;

  return (
    isNotNil(window.processName) &&
    window.processName.toLowerCase() === target.name.toLowerCase()
  );
}

function findTargetWindow(
  target: TargetedMonitor,
  windows: WindowInfo[]
): WindowInfo | undefined {
  return windows.find(window => matchesTarget(target, window));
}

function noWindowReason(target: TargetedMonitor): string {
  return target.kind === 'pid'
    ? `PID ${target.pid} had no visible window.`
    : `Process '${target.name}' had no visible window.`;
}

function listingFailureReason(target: TargetedMonitor, error: string): string {
  return `${noWindowReason(target)} (Listing windows failed: ${error}.)`;
}

function describeTarget(target: TargetedMonitor): string {
  return target.kind === 'pid' ? String(target.pid) : `'${target.name}'`;
}

function captureFailureReason(target: TargetedMonitor, error: string): string {
  return `Capturing the window of process ${describeTarget(target)} failed: ${error}.`;
}

function windowFallbackNote(target: TargetedMonitor, reason: string): string {
  return `${reason} Captured the entire screen instead of the window of process ${describeTarget(target)}.`;
}

function fallbackIdentity(target: TargetedMonitor): {
  pid?: number;
  processName?: string;
} {
  return target.kind === 'pid'
    ? { pid: target.pid }
    : { processName: target.name };
}

function windowOutcome(
  target: TargetedMonitor,
  window: WindowInfo
): CaptureOutcome {
  return target.kind === 'pid'
    ? { mode: 'window', pid: target.pid }
    : { mode: 'window', pid: window.pid, processName: target.name };
}

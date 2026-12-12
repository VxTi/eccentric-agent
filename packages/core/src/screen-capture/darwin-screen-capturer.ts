import { Result } from '@eccentric-agent/common';
import {
  type CaptureCommand,
  ScreenCapturer,
  type WindowInfo,
}                 from './screen-capturer';

export class DarwinScreenCapturer extends ScreenCapturer {
  public windowListCommand(): CaptureCommand {
    return { command: 'osascript', args: ['-e', darwinWindowListScript()] };
  }

  public wholeScreenCommands(tempFilePath: string): CaptureCommand[] {
    return [{ command: 'screencapture', args: ['-x', tempFilePath] }];
  }

  public windowRegionCommand(
    window: WindowInfo,
    tempFilePath: string
  ): Result<CaptureCommand, string> {
    const { x, y, width, height } = window.bounds;
    return Result.Ok({
      command: 'screencapture',
      args: [`-R${x},${y},${width},${height}`, '-x', tempFilePath],
    });
  }
}

/**
 * AppleScript that enumerates the visible application processes and prints
 * one line per front window as
 * `pid<TAB>processName<TAB>windowId<TAB>x<TAB>y<TAB>width<TAB>height`
 * (position is the window's top-left in points, windowId stays empty).
 * Per-process window access is wrapped in try so processes without windows
 * are skipped.
 */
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

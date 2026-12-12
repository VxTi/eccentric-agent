import { isNil } from '@vxti/typed';
import { Result } from '@eccentric-agent/common';
import {
  type CaptureCommand,
  ScreenCapturer,
  type WindowInfo,
}                 from './screen-capturer';

export class LinuxScreenCapturer extends ScreenCapturer {
  windowListCommand(): CaptureCommand {
    return { command: 'sh', args: ['-c', linuxWindowListScript()] };
  }

  wholeScreenCommands(tempFilePath: string): CaptureCommand[] {
    return [
      { command: 'gnome-screenshot', args: ['-f', tempFilePath] },
      { command: 'scrot', args: [tempFilePath] },
      { command: 'import', args: ['-window', 'root', tempFilePath] },
    ];
  }

  windowRegionCommand(
    window: WindowInfo,
    tempFilePath: string
  ): Result<CaptureCommand, string> {
    if (isNil(window.windowId)) {
      return Result.Error('the window has no X11 window id');
    }
    return Result.Ok({
      command: 'import',
      args: ['-window', window.windowId, tempFilePath],
    });
  }
}

/**
 * Enumerates visible top-level windows on Linux via xdotool and prints one
 * line per window as
 * `pid<TAB>processName<TAB>windowId<TAB>x<TAB>y<TAB>width<TAB>height`
 * (hex window id, kept for `import -window`). Requires X11 and may not work
 * under Wayland.
 */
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

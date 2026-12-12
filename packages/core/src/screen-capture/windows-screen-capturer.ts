import { Result } from '@eccentric-agent/common';
import {
  type CaptureCommand,
  ScreenCapturer,
  type WindowInfo,
}                 from './screen-capturer';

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

export class WindowsScreenCapturer extends ScreenCapturer {
  windowListCommand(): CaptureCommand {
    return powershellCommand(windowsWindowListScript());
  }

  wholeScreenCommands(tempFilePath: string): CaptureCommand[] {
    return [
      powershellCommand(
        windowsCopyScreenScript(
          '[System.Windows.Forms.SystemInformation]::VirtualScreen',
          tempFilePath
        )
      ),
    ];
  }

  windowRegionCommand(
    window: WindowInfo,
    tempFilePath: string
  ): Result<CaptureCommand, string> {
    const { x, y, width, height } = window.bounds;
    return Result.Ok(
      powershellCommand(
        windowsCopyScreenScript(
          `[pscustomobject]@{ X = ${x}; Y = ${y}; Width = ${width}; Height = ${height} }`,
          tempFilePath
        )
      )
    );
  }
}

function powershellCommand(script: string): CaptureCommand {
  return {
    command: 'powershell.exe',
    args: ['-NoProfile', '-NonInteractive', '-Command', script],
  };
}

function powershellString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function windowsCopyScreenScript(
  screenBoundsExpression: string,
  tempFilePath: string
): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.Drawing',
    'Add-Type -AssemblyName System.Windows.Forms',
    `$bounds = ${screenBoundsExpression}`,
    '$bitmap = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height',
    '$graphics = [System.Drawing.Graphics]::FromImage($bitmap)',
    '$graphics.CopyFromScreen($bounds.X, $bounds.Y, 0, 0, $bitmap.Size)',
    `$bitmap.Save(${powershellString(tempFilePath)}, [System.Drawing.Imaging.ImageFormat]::Png)`,
    "Write-Output 'OK'",
  ].join('\n');
}

/**
 * Enumerates all visible top-level windows via EnumWindows and prints one
 * line per window as
 * `pid<TAB>processName<TAB>windowId<TAB>x<TAB>y<TAB>width<TAB>height`
 * (process names come from a Get-Process map, windowId stays empty).
 */
function windowsWindowListScript(): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    `Add-Type @'\n${SCREEN_WINDOW_SOURCE}\n'@`,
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

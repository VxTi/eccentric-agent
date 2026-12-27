import type { SessionId } from '../../session/session';
import type { ToolChannelParams } from '../tool-definition';
import type { Result, SuccessResult } from '@eccentric-agent/utils';
import type { AgentBase } from '../../agent-base';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as path from 'node:path';
import { NotifierChannel } from '../../events/notifier';
import { createAgent } from '../../__testutils__/agent-fixtures';
import { mockSession } from '../../__testutils__/session-fixtures';
import {
  mockFs,
  resetMockFs,
} from '@eccentric-agent/utils/__testutils__/mock-fs';
import { ToolSelectionOption } from '../tool-definition';
import { captureScreen } from '../../screen-capture/capturer';
import { DarwinScreenCapturer } from '../../screen-capture/darwin-screen-capturer';
import { LinuxScreenCapturer } from '../../screen-capture/linux-screen-capturer';
import {
  buildTempFilePath,
  type WindowBounds,
  type WindowInfo,
} from '../../screen-capture/screen-capturer';
import { WindowsScreenCapturer } from '../../screen-capture/windows-screen-capturer';
import { screenCapture } from './screen-capture';

const { execFileMock, unlinkMock, MOCK_TMP_DIR, MOCK_UUID } = vi.hoisted(
  () => ({
    execFileMock: vi.fn(),
    unlinkMock: vi.fn(),
    MOCK_TMP_DIR: '/screen-capture-test',
    MOCK_UUID: '0123abcd-7',
  })
);

vi.mock('node:child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, execFile: execFileMock };
});

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const { mockNodeFsPromisesModule } =
    await import('@eccentric-agent/utils/__testutils__/mock-fs');
  return { ...mockNodeFsPromisesModule(actual), unlink: unlinkMock };
});

vi.mock('node:os', async importOriginal => {
  const actual = await importOriginal<typeof import('node:os')>();
  const tmpdir = (): string => MOCK_TMP_DIR;
  return { ...actual, tmpdir, default: { ...actual, tmpdir } };
});

vi.mock('uuid', () => ({ v7: () => MOCK_UUID }));

const channel = new NotifierChannel<ToolChannelParams>(
  'test',
  mockSession({ sessionId: 'test-session' as SessionId }),
  () => {}
);
const signal = new AbortController().signal;
const agent: AgentBase = createAgent('/screen-capture-test');

const TEMP_PATH = path.join(
  MOCK_TMP_DIR,
  `eccentric-screen-capture-${MOCK_UUID}.png`
);
const PNG_CONTENT = 'binary-png-bytes';

interface ExecResponse {
  command: string;
  stdout?: string;
  error?: Error;
}

type ExecCallback = (
  error: Error | null,
  stdout?: string,
  stderr?: string
) => void;

function respondInOrder(responses: ExecResponse[]): void {
  let index = 0;
  execFileMock.mockImplementation(
    (
      command: string,
      _args: string[],
      _options: object,
      callback: ExecCallback
    ) => {
      const response = responses[index];
      index += 1;
      if (response === undefined) {
        callback(new Error(`unexpected command: ${command}`));
        return;
      }
      callback(response.error ?? null, response.stdout ?? '');
    }
  );
}

function stageCapture(
  platform: NodeJS.Platform,
  responses: ExecResponse[]
): void {
  setPlatform(platform);
  mockFs.files.set(TEMP_PATH, PNG_CONTENT);
  respondInOrder(responses);
}

function enoent(command: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`spawn ${command} ENOENT`), {
    code: 'ENOENT',
  });
}

function calledCommands(): Array<{ command: string; args: string[] }> {
  return execFileMock.mock.calls.map(call => ({
    command: call[0],
    args: call[1],
  }));
}

function expectOk<T, E = string>(result: Result<T, E>): SuccessResult<T> {
  expect.assert(result.ok);
  return result;
}

function expectError<T, E = string>(result: Result<T, E>): E {
  expect.assert(!result.ok);
  return result.error;
}

beforeEach(() => {
  resetMockFs();
  execFileMock.mockReset();
  unlinkMock.mockReset();
  unlinkMock.mockImplementation((filePath: string) => {
    mockFs.files.delete(filePath);
  });
});

const REAL_PLATFORM = process.platform;

afterEach(() => {
  Object.defineProperty(process, 'platform', {
    value: REAL_PLATFORM,
    configurable: true,
  });
});

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', {
    value: platform,
    configurable: true,
  });
}

function windowAt(bounds: WindowBounds): WindowInfo {
  return { pid: 4242, bounds };
}

describe('platform command builders', () => {
  it('builds the darwin whole-screen command', () => {
    expect(
      new DarwinScreenCapturer().wholeScreenCommands('/tmp/shot.png')
    ).toEqual([{ command: 'screencapture', args: ['-x', '/tmp/shot.png'] }]);
  });

  it('builds the darwin window-listing command', () => {
    const resolved = new DarwinScreenCapturer().windowListCommand();

    expect(resolved.command).toBe('osascript');
    expect(resolved.args[0]).toBe('-e');
    expect(resolved.args[1]).toContain('System Events');
    expect(resolved.args[1]).toContain('visible is true');
  });

  it('builds the darwin region-capture command for window bounds', () => {
    const resolved = expectOk(
      new DarwinScreenCapturer().windowRegionCommand(
        windowAt({ x: 0, y: 33, width: 1728, height: 1084 }),
        '/tmp/shot.png'
      )
    );

    expect(resolved.data).toEqual({
      command: 'screencapture',
      args: ['-R0,33,1728,1084', '-x', '/tmp/shot.png'],
    });
  });

  it('builds the windows whole-screen command', () => {
    const [resolved] = new WindowsScreenCapturer().wholeScreenCommands(
      '/tmp/shot.png'
    );

    expect(resolved?.command).toBe('powershell.exe');
    expect(resolved?.args).toContain('-NoProfile');
    expect(resolved?.args.join(' ')).toContain('CopyFromScreen');
    expect(resolved?.args.join(' ')).toContain('/tmp/shot.png');
  });

  it('escapes single quotes in the windows temp path', () => {
    const [resolved] = new WindowsScreenCapturer().wholeScreenCommands(
      "C:\\Users\\o'brien\\shot.png"
    );

    expect(resolved?.args.join(' ')).toContain(
      "'C:\\Users\\o''brien\\shot.png'"
    );
  });

  it('builds the windows window-listing command', () => {
    const resolved = new WindowsScreenCapturer().windowListCommand();

    expect(resolved.command).toBe('powershell.exe');
    expect(resolved.args).toContain('-NoProfile');
    expect(resolved.args.join(' ')).toContain('EnumWindows');
    expect(resolved.args.join(' ')).toContain('Get-Process');
  });

  it('builds the windows region-capture command for window bounds', () => {
    const resolved = expectOk(
      new WindowsScreenCapturer().windowRegionCommand(
        windowAt({ x: 10, y: 20, width: 800, height: 600 }),
        '/tmp/shot.png'
      )
    );

    expect(resolved.data.command).toBe('powershell.exe');
    expect(resolved.data.args.join(' ')).toContain('CopyFromScreen');
    expect(resolved.data.args.join(' ')).toContain('/tmp/shot.png');
  });

  it('builds linux whole-screen candidates in priority order', () => {
    expect(
      new LinuxScreenCapturer().wholeScreenCommands('/tmp/shot.png')
    ).toEqual([
      { command: 'gnome-screenshot', args: ['-f', '/tmp/shot.png'] },
      { command: 'scrot', args: ['/tmp/shot.png'] },
      { command: 'import', args: ['-window', 'root', '/tmp/shot.png'] },
    ]);
  });

  it('builds the linux xdotool window-listing command and window capture', () => {
    const linux = new LinuxScreenCapturer();

    expect(linux.windowListCommand()).toEqual({
      command: 'sh',
      args: ['-c', expect.stringContaining('xdotool')],
    });
    expect(
      expectOk(
        linux.windowRegionCommand(
          {
            pid: 4242,
            windowId: '0x1a2b',
            bounds: { x: 0, y: 0, width: 1, height: 1 },
          },
          '/tmp/shot.png'
        )
      ).data
    ).toEqual({
      command: 'import',
      args: ['-window', '0x1a2b', '/tmp/shot.png'],
    });
  });

  it('errors when a linux window has no X11 window id', () => {
    const error = expectError(
      new LinuxScreenCapturer().windowRegionCommand(
        windowAt({ x: 0, y: 0, width: 1, height: 1 }),
        '/tmp/shot.png'
      )
    );

    expect(error).toContain('X11 window id');
  });

  it('builds the temp file path from tmpdir and a uuid', () => {
    expect(buildTempFilePath()).toBe(TEMP_PATH);
  });
});

describe('screen_capture', () => {
  it('captures the whole screen on darwin when no pid is given', async () => {
    stageCapture('darwin', [{ command: 'screencapture', stdout: '' }]);

    const result = expectOk(
      await screenCapture.handle({ input: {}, channel, signal, agent })
    );

    expect(calledCommands()).toEqual([
      { command: 'screencapture', args: ['-x', TEMP_PATH] },
    ]);
    expect(result.data.data).toEqual({ mode: 'screen' });
    expect(result.data.artifacts).toEqual([
      {
        type: 'image',
        mimeType: 'image/png',
        data: Buffer.from(PNG_CONTENT).toString('base64'),
      },
    ]);
  });

  it('captures the front window of a pid on darwin via listing and a region capture', async () => {
    stageCapture('darwin', [
      { command: 'osascript', stdout: '4242\tSafari\t\t0\t33\t1728\t1084' },
      { command: 'screencapture', stdout: '' },
    ]);

    const result = expectOk(
      await screenCapture.handle({
        input: { pid: 4242 },
        channel,
        signal,
        agent,
      })
    );

    const [listingCommand, captureCommand] = calledCommands();

    expect(listingCommand?.command).toBe('osascript');
    expect(captureCommand).toEqual({
      command: 'screencapture',
      args: ['-R0,33,1728,1084', '-x', TEMP_PATH],
    });
    expect(result.data.data).toEqual({ mode: 'window', pid: 4242 });
  });

  it('falls back to the whole screen when the darwin listing fails', async () => {
    stageCapture('darwin', [
      { command: 'osascript', error: enoent('osascript') },
      { command: 'screencapture', stdout: '' },
    ]);

    const result = expectOk(
      await screenCapture.handle({
        input: { pid: 4242 },
        channel,
        signal,
        agent,
      })
    );

    expect(calledCommands()).toEqual([
      { command: 'osascript', args: expect.any(Array) },
      { command: 'screencapture', args: ['-x', TEMP_PATH] },
    ]);
    expect(result.data.data).toEqual({
      mode: 'screen',
      pid: 4242,
      note: expect.stringContaining('no visible window'),
    });
    expect(result.data.data.note).toContain('4242');
  });

  it('falls back to the whole screen when the darwin listing stdout is unparseable', async () => {
    stageCapture('darwin', [
      { command: 'osascript', stdout: 'not a window listing' },
      { command: 'screencapture', stdout: '' },
    ]);

    const result = expectOk(
      await screenCapture.handle({
        input: { pid: 4242 },
        channel,
        signal,
        agent,
      })
    );

    expect(calledCommands()).toEqual([
      { command: 'osascript', args: expect.any(Array) },
      { command: 'screencapture', args: ['-x', TEMP_PATH] },
    ]);
    expect(result.data.data).toEqual({
      mode: 'screen',
      pid: 4242,
      note: expect.stringContaining('no visible window'),
    });
  });

  it('falls back to the whole screen when the darwin pid is absent from the listing', async () => {
    stageCapture('darwin', [
      { command: 'osascript', stdout: '9999\tFinder\t\t0\t0\t100\t100' },
      { command: 'screencapture', stdout: '' },
    ]);

    const result = expectOk(
      await screenCapture.handle({
        input: { pid: 4242 },
        channel,
        signal,
        agent,
      })
    );

    expect(calledCommands()).toEqual([
      { command: 'osascript', args: expect.any(Array) },
      { command: 'screencapture', args: ['-x', TEMP_PATH] },
    ]);
    expect(result.data.data).toEqual({
      mode: 'screen',
      pid: 4242,
      note: expect.stringContaining('no visible window'),
    });
  });

  it('falls back to the whole screen when the darwin window capture fails', async () => {
    stageCapture('darwin', [
      { command: 'osascript', stdout: '4242\tSafari\t\t0\t33\t1728\t1084' },
      { command: 'screencapture', error: new Error('window gone') },
      { command: 'screencapture', stdout: '' },
    ]);

    const result = expectOk(
      await screenCapture.handle({
        input: { pid: 4242 },
        channel,
        signal,
        agent,
      })
    );

    expect(calledCommands()).toHaveLength(3);
    expect(result.data.data).toEqual({
      mode: 'screen',
      pid: 4242,
      note: expect.stringContaining('failed'),
    });
  });

  it('falls back to the whole screen on linux when the window listing fails', async () => {
    stageCapture('linux', [
      { command: 'sh', error: new Error('xdotool: not found') },
      { command: 'gnome-screenshot', stdout: '' },
    ]);

    const result = expectOk(
      await screenCapture.handle({
        input: { pid: 4242 },
        channel,
        signal,
        agent,
      })
    );

    expect(calledCommands()).toEqual([
      { command: 'sh', args: expect.any(Array) },
      { command: 'gnome-screenshot', args: ['-f', TEMP_PATH] },
    ]);
    expect(result.data.data).toEqual({
      mode: 'screen',
      pid: 4242,
      note: expect.stringContaining('no visible window'),
    });
  });

  it('tries linux whole-screen tools in priority order', async () => {
    stageCapture('linux', [
      { command: 'gnome-screenshot', error: enoent('gnome-screenshot') },
      { command: 'scrot', stdout: '' },
    ]);

    const result = expectOk(
      await screenCapture.handle({ input: {}, channel, signal, agent })
    );

    expect(calledCommands()).toEqual([
      { command: 'gnome-screenshot', args: ['-f', TEMP_PATH] },
      { command: 'scrot', args: [TEMP_PATH] },
    ]);
    expect(result.data.data).toEqual({ mode: 'screen' });
  });

  it('captures a visible window on windows via listing and region capture', async () => {
    stageCapture('win32', [
      {
        command: 'powershell.exe',
        stdout: '4242\tnotepad\t\t10\t20\t800\t600',
      },
      { command: 'powershell.exe', stdout: 'OK' },
    ]);

    const result = expectOk(
      await screenCapture.handle({
        input: { pid: 4242 },
        channel,
        signal,
        agent,
      })
    );

    expect(calledCommands()).toHaveLength(2);
    expect(result.data.data).toEqual({ mode: 'window', pid: 4242 });
  });

  it('falls back to the whole screen on windows when the listing has no matching pid', async () => {
    stageCapture('win32', [
      { command: 'powershell.exe', stdout: '111\texplorer\t\t0\t0\t100\t100' },
      { command: 'powershell.exe', stdout: 'OK' },
    ]);

    const result = expectOk(
      await screenCapture.handle({
        input: { pid: 4242 },
        channel,
        signal,
        agent,
      })
    );

    expect(calledCommands()).toHaveLength(2);
    expect(result.data.data).toEqual({
      mode: 'screen',
      pid: 4242,
      note: expect.stringContaining('no visible window'),
    });
  });

  it('reports a clear error when no linux capture tool is available', async () => {
    setPlatform('linux');
    respondInOrder([
      { command: 'gnome-screenshot', error: enoent('gnome-screenshot') },
      { command: 'scrot', error: enoent('scrot') },
      { command: 'import', error: enoent('import') },
    ]);

    const error = expectError(
      await screenCapture.handle({ input: {}, channel, signal, agent })
    );

    expect(error).toContain('gnome-screenshot');
    expect(error).toContain('scrot');
    expect(error).toContain('import');
    expect(unlinkMock).toHaveBeenCalledWith(TEMP_PATH);
  });

  it('errors on an unsupported platform', async () => {
    setPlatform('freebsd');

    const error = expectError(
      await screenCapture.handle({ input: {}, channel, signal, agent })
    );

    expect(error).toContain('freebsd');
    expect(execFileMock).not.toHaveBeenCalled();
  });

  it('errors when the capture produced no image file and still cleans up', async () => {
    setPlatform('darwin');
    respondInOrder([{ command: 'screencapture', stdout: '' }]);

    const error = expectError(
      await screenCapture.handle({ input: {}, channel, signal, agent })
    );

    expect(error).toContain('could not be read');
    expect(unlinkMock).toHaveBeenCalledWith(TEMP_PATH);
  });

  it('reports the underlying failure when the whole-screen capture fails', async () => {
    setPlatform('darwin');
    respondInOrder([
      { command: 'screencapture', error: new Error('operation not permitted') },
    ]);

    const error = expectError(
      await screenCapture.handle({ input: {}, channel, signal, agent })
    );

    expect(error).toContain('screencapture');
    expect(error).toContain('operation not permitted');
    expect(unlinkMock).toHaveBeenCalledWith(TEMP_PATH);
  });

  it('always requires approval', () => {
    expect(screenCapture.requiresApproval({ input: {}, channel, agent })).toBe(
      true
    );
  });

  it('offers only Approve and Deny — never always-allow', async () => {
    const approval = await screenCapture.approvalOptions({
      input: { pid: 4242 },
      channel,
      agent,
    });

    expect(approval.title).toContain('Screen capture permission');
    expect(approval.description).toContain('4242');
    const options = approval.options.map(option => option.option);
    expect(options).toContain(ToolSelectionOption.ALLOW);
    expect(options).toContain(ToolSelectionOption.DENY);
    expect(options).not.toContain(ToolSelectionOption.ALWAYS_ALLOW);
  });

  it('describes a whole-screen capture in the approval request', async () => {
    const approval = await screenCapture.approvalOptions({
      input: {},
      channel,
      agent,
    });

    expect(approval.description).toContain('entire screen');
  });

  it('summarizes input and output meaningfully', () => {
    expect(
      screenCapture.inputToString({ input: { pid: 4242 }, channel, agent })
    ).toContain('4242');
    expect(
      screenCapture.inputToString({
        input: { processName: 'chrome' },
        channel,
        agent,
      })
    ).toContain('chrome');
    expect(
      screenCapture.inputToString({ input: {}, channel, agent })
    ).toContain('screen');

    const fallbackOutput = screenCapture.outputToString({
      output: {
        mode: 'screen',
        pid: 4242,
        note: 'PID 4242 had no visible window.',
      },
      channel,
      context: {},
      agent,
    });
    expect(fallbackOutput).toContain('entire screen');
    expect(fallbackOutput).toContain('PID 4242 had no visible window');
    expect(
      screenCapture.outputToString({
        output: { mode: 'window', pid: 4242 },
        channel,
        context: {},
        agent,
      })
    ).toContain('window of process 4242');
    expect(
      screenCapture.outputToString({
        output: { mode: 'window', processName: 'chrome' },
        channel,
        context: {},
        agent,
      })
    ).toContain("window of process 'chrome'");
  });
});

describe('process targets', () => {
  it('parses the listing into windows and skips malformed lines', async () => {
    setPlatform('darwin');
    respondInOrder([
      {
        command: 'osascript',
        stdout:
          '4242\tSafari\t\t0\t33\t1728\t1084\n' +
          'garbage line\n' +
          '4243\tFinder\t\t-5\t0\t100\t100\n' +
          '9999\tBroken\t\t1\t1\t0\t10\n',
      },
    ]);

    const windows = expectOk(await new DarwinScreenCapturer().listWindows());

    expect(windows.data).toEqual([
      {
        pid: 4242,
        processName: 'Safari',
        bounds: { x: 0, y: 33, width: 1728, height: 1084 },
      },
      {
        pid: 4243,
        processName: 'Finder',
        bounds: { x: -5, y: 0, width: 100, height: 100 },
      },
    ]);
  });

  it('resolves a process name case-insensitively and captures its window', async () => {
    stageCapture('darwin', [
      { command: 'osascript', stdout: '4242\tChrome\t\t0\t0\t800\t600' },
      { command: 'screencapture', stdout: '' },
    ]);

    const result = expectOk(
      await captureScreen({ kind: 'name', name: 'chrome' })
    );

    const [, captureCommand] = calledCommands();
    expect(captureCommand).toEqual({
      command: 'screencapture',
      args: ['-R0,0,800,600', '-x', TEMP_PATH],
    });
    expect(result.data.outcome).toEqual({
      mode: 'window',
      pid: 4242,
      processName: 'chrome',
    });
  });

  it('falls back to the whole screen when no window matches the name', async () => {
    stageCapture('darwin', [
      { command: 'osascript', stdout: '9999\tFinder\t\t0\t0\t100\t100' },
      { command: 'screencapture', stdout: '' },
    ]);

    const result = expectOk(
      await captureScreen({ kind: 'name', name: 'chrome' })
    );

    expect(calledCommands()).toHaveLength(2);
    expect(result.data.outcome).toEqual({
      mode: 'screen',
      processName: 'chrome',
      note: expect.stringContaining('chrome'),
    });
  });
});

import { exec } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import {
  EditorType,
  getHostEditor,
  getOpenEditors,
  isEditorOpen,
  isHostEditor,
  isJetbrainsHostEditor,
} from './editor-utils';

vi.mock('node:child_process', () => ({ exec: vi.fn() }));

function mockProcessList(stdout: string): void {
  vi.mocked(exec).mockImplementation(((
    _command: string,
    callback: (error: null, result: { stdout: string }) => void
  ) => {
    callback(null, { stdout });
    return {} as never;
  }) as never);
}

describe('getHostEditor', () => {
  it('detects VSCode via TERM_PROGRAM', () => {
    expect(getHostEditor({ TERM_PROGRAM: 'vscode' })).toBe(EditorType.VSCODE);
  });

  it('detects Cursor via CURSOR_CLI even when TERM_PROGRAM looks like VSCode', () => {
    const env = { CURSOR_CLI: '1', TERM_PROGRAM: 'vscode' };
    expect(getHostEditor(env)).toBe(EditorType.CURSOR);
  });

  it('detects WebStorm via the macOS bundle identifier', () => {
    const env = {
      TERMINAL_EMULATOR: 'JetBrains-JediTerm',
      __CFBundleIdentifier: 'com.jetbrains.webstorm',
    };
    expect(getHostEditor(env)).toBe(EditorType.WEBSTORM);
  });

  it('detects IntelliJ via the macOS bundle identifier', () => {
    expect(
      getHostEditor({ __CFBundleIdentifier: 'com.jetbrains.intellij' })
    ).toBe(EditorType.INTELLIJ);
  });

  it('falls back to IntelliJ for any JetBrains terminal without a bundle identifier', () => {
    expect(getHostEditor({ TERMINAL_EMULATOR: 'JetBrains-JediTerm' })).toBe(
      EditorType.INTELLIJ
    );
    expect(getHostEditor({ INTELLIJ: 'yes' })).toBe(EditorType.INTELLIJ);
  });

  it('returns null in a plain terminal', () => {
    expect(getHostEditor({})).toBeNull();
    expect(getHostEditor({ TERM_PROGRAM: 'iTerm.app' })).toBeNull();
  });
});

describe('isJetbrainsHostEditor', () => {
  it('is true for JetBrains IDE terminals', () => {
    expect(
      isJetbrainsHostEditor({ TERMINAL_EMULATOR: 'JetBrains-JediTerm' })
    ).toBe(true);
    expect(isJetbrainsHostEditor({ INTELLIJ: 'yes' })).toBe(true);
    expect(
      isJetbrainsHostEditor({ __CFBundleIdentifier: 'com.jetbrains.webstorm' })
    ).toBe(true);
    expect(
      isJetbrainsHostEditor({ __CFBundleIdentifier: 'com.jetbrains.intellij' })
    ).toBe(true);
  });

  it('is false for other editors and plain terminals', () => {
    expect(isJetbrainsHostEditor({ TERM_PROGRAM: 'vscode' })).toBe(false);
    expect(isJetbrainsHostEditor({ CURSOR_CLI: '1' })).toBe(false);
    expect(isJetbrainsHostEditor({})).toBe(false);
  });
});

describe('isHostEditor', () => {
  it('is true only for the editor hosting this process', () => {
    expect(isHostEditor(EditorType.VSCODE, { TERM_PROGRAM: 'vscode' })).toBe(
      true
    );
    expect(isHostEditor(EditorType.CURSOR, { TERM_PROGRAM: 'vscode' })).toBe(
      false
    );
  });
});

describe('getOpenEditors', () => {
  it('matches macOS app bundles in the command list', async () => {
    mockProcessList(
      [
        '/Applications/Visual Studio Code.app/Contents/MacOS/Electron',
        '/Applications/WebStorm.app/Contents/MacOS/webstorm',
        '/Applications/IntelliJ IDEA.app/Contents/MacOS/idea',
        '/usr/sbin/cfprefsd agent',
      ].join('\n')
    );

    await expect(getOpenEditors('darwin')).resolves.toEqual([
      EditorType.VSCODE,
      EditorType.WEBSTORM,
      EditorType.INTELLIJ,
    ]);
  });

  it('matches exact process names on Linux', async () => {
    mockProcessList(['idea', 'code', 'code-server-helper', 'bash'].join('\n'));

    await expect(getOpenEditors('linux')).resolves.toEqual([
      EditorType.VSCODE,
      EditorType.INTELLIJ,
    ]);
  });

  it('parses tasklist CSV output on Windows', async () => {
    mockProcessList(
      [
        '"Code.exe","4321","Console","1","123,456 K"',
        '"idea64.exe","5678","Console","1","987,654 K"',
        '"explorer.exe","999","Console","1","50,000 K"',
      ].join('\n')
    );

    await expect(getOpenEditors('win32')).resolves.toEqual([
      EditorType.VSCODE,
      EditorType.INTELLIJ,
    ]);
  });

  it('rejects on unsupported platforms', async () => {
    await expect(getOpenEditors('freebsd')).rejects.toThrow();
  });

  it('rejects when the process list command fails', async () => {
    vi.mocked(exec).mockImplementation(((
      _command: string,
      callback: (error: Error) => void
    ) => {
      callback(new Error('ps failed'));
      return {} as never;
    }) as never);

    await expect(getOpenEditors('darwin')).rejects.toThrow('ps failed');
  });
});

describe('isEditorOpen', () => {
  it('reports whether an editor has a running process', async () => {
    mockProcessList('/Applications/Cursor.app/Contents/MacOS/Electron\n');

    await expect(isEditorOpen(EditorType.CURSOR, 'darwin')).resolves.toBe(true);
    await expect(isEditorOpen(EditorType.VSCODE, 'darwin')).resolves.toBe(
      false
    );
  });
});

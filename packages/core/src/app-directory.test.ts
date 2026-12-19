import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fakeFs,
  resetFakeFs,
} from '@eccentric-agent/utils/__testutils__/fake-fs';

vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const { fakeNodeFsModule } =
    await import('@eccentric-agent/utils/__testutils__/fake-fs');
  return fakeNodeFsModule(actual);
});

import {
  APPLICATION_DIRECTORY_NAME,
  SESSION_DIRECTORY_NAME,
  SESSION_LOG_FILE_NAME,
  getApplicationDirectory,
  getApplicationLogFilePath,
  getSessionLogFilePath,
  resetApplicationDirectoryCache,
} from './app-directory';

const TEST_HOME = '/home/tester';
const darwinAppRoot = path.join(TEST_HOME, 'Library', 'Application Support');

const platformDescriptor = Object.getOwnPropertyDescriptor(
  process,
  'platform'
) as PropertyDescriptor;

function usePlatform(platform: string): void {
  Object.defineProperty(process, 'platform', {
    configurable: true,
    enumerable: true,
    value: platform,
  });
}

beforeEach(() => {
  resetFakeFs();
  resetApplicationDirectoryCache();
  fakeFs.mkdirSync.mockClear();
  vi.spyOn(os, 'homedir').mockReturnValue(TEST_HOME);
});

afterEach(() => {
  Object.defineProperty(process, 'platform', platformDescriptor);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('application directory', () => {
  it('creates the Eccentric Agent directory under the platform app-data root', () => {
    const directory = getApplicationDirectory();

    expect(directory).toBe(
      path.join(darwinAppRoot, APPLICATION_DIRECTORY_NAME)
    );
    expect(fakeFs.directories.has(directory)).toBe(true);
  });

  it('creates the directory only once across repeated calls', () => {
    getApplicationDirectory();
    getApplicationDirectory();

    expect(fakeFs.mkdirSync).toHaveBeenCalledExactlyOnceWith(
      path.join(darwinAppRoot, APPLICATION_DIRECTORY_NAME),
      { recursive: true }
    );
  });

  it('re-resolves the directory after a cache reset', () => {
    getApplicationDirectory();
    resetApplicationDirectoryCache();
    getApplicationDirectory();

    expect(fakeFs.mkdirSync).toHaveBeenCalledTimes(2);
  });

  it('places the log file inside the application directory', () => {
    expect(getApplicationLogFilePath()).toBe(
      path.join(
        darwinAppRoot,
        APPLICATION_DIRECTORY_NAME,
        'eccentric-agent.log'
      )
    );
  });

  it('places the session log file under sessions/<sessionId> and creates the directory', () => {
    const sessionDirectory = path.join(
      darwinAppRoot,
      APPLICATION_DIRECTORY_NAME,
      SESSION_DIRECTORY_NAME,
      'session-1'
    );

    expect(getSessionLogFilePath('session-1')).toBe(
      path.join(sessionDirectory, SESSION_LOG_FILE_NAME)
    );
    expect(fakeFs.directories.has(sessionDirectory)).toBe(true);
  });

  it('creates the session directory only once across repeated calls', () => {
    const sessionDirectory = path.join(
      darwinAppRoot,
      APPLICATION_DIRECTORY_NAME,
      SESSION_DIRECTORY_NAME,
      'session-1'
    );

    const first = getSessionLogFilePath('session-1');
    const second = getSessionLogFilePath('session-1');

    expect(second).toBe(first);
    expect(
      fakeFs.mkdirSync.mock.calls.filter(
        ([directory]) => directory === sessionDirectory
      )
    ).toHaveLength(1);
  });

  it.each`
    sessionId
    ${'../escape'}
    ${'nested/path'}
    ${'..\\escape'}
    ${'has space'}
    ${''}
  `('rejects the traversal-unsafe session id "$sessionId"', ({ sessionId }) => {
    expect(() => getSessionLogFilePath(sessionId)).toThrow(
      'Invalid session id'
    );
  });

  it('resolves the Windows app-data root from APPDATA', () => {
    usePlatform('win32');
    vi.stubEnv('APPDATA', 'C:\\Users\\tester\\AppData\\Roaming');

    expect(getApplicationDirectory()).toBe(
      path.join(
        'C:\\Users\\tester\\AppData\\Roaming',
        APPLICATION_DIRECTORY_NAME
      )
    );
  });

  it('resolves the Linux app-data root from XDG_DATA_HOME', () => {
    usePlatform('linux');
    vi.stubEnv('XDG_DATA_HOME', '/xdg/data');

    expect(getApplicationDirectory()).toBe(
      path.join('/xdg/data', APPLICATION_DIRECTORY_NAME)
    );
  });

  it('falls back to ~/.local/share when XDG_DATA_HOME is unset', () => {
    usePlatform('linux');

    expect(getApplicationDirectory()).toBe(
      path.join(TEST_HOME, '.local', 'share', APPLICATION_DIRECTORY_NAME)
    );
  });
});

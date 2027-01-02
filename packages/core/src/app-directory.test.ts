import { mockFilePath, Platform, testPlatform } from '@eccentric-agent/utils';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  mockFs,
  resetMockFs,
} from '@eccentric-agent/utils/__testutils__/mock-fs';
import {
  APPLICATION_DIRECTORY_NAME,
  SESSION_DIRECTORY_NAME,
  SESSION_LOG_FILE_NAME,
  getApplicationDirectory,
  getApplicationLogFilePath,
  getSessionLogFilePath,
  resetApplicationDirectoryCache,
} from './app-directory';
import { createSessionId } from './session';

const TEST_HOME = mockFilePath('/home/tester');
const darwinAppRoot = path.join(TEST_HOME, 'Library', 'Application Support');

beforeEach(() => {
  resetMockFs();
  resetApplicationDirectoryCache();
  mockFs.mkdirSync.mockClear();
  vi.spyOn(os, 'homedir').mockReturnValue(TEST_HOME);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('application directory', () => {
  testPlatform(
    'creates the Eccentric Agent directory under the platform app-data root',
    Platform.DARWIN,
    () => {
      const directory = getApplicationDirectory();

      expect(directory).toBe(
        path.join(darwinAppRoot, APPLICATION_DIRECTORY_NAME)
      );
      expect(mockFs.directories.has(directory)).toBe(true);
    }
  );

  testPlatform(
    'creates the directory only once across repeated calls',
    Platform.DARWIN,
    () => {
      getApplicationDirectory();
      getApplicationDirectory();

      expect(mockFs.mkdirSync).toHaveBeenCalledExactlyOnceWith(
        path.join(darwinAppRoot, APPLICATION_DIRECTORY_NAME),
        { recursive: true }
      );
    }
  );

  testPlatform(
    're-resolves the directory after a cache reset',
    Platform.DARWIN,
    () => {
      getApplicationDirectory();
      resetApplicationDirectoryCache();
      getApplicationDirectory();

      expect(mockFs.mkdirSync).toHaveBeenCalledTimes(2);
    }
  );

  testPlatform(
    'places the log file inside the application directory',
    Platform.DARWIN,
    () => {
      expect(getApplicationLogFilePath()).toBe(
        path.join(
          darwinAppRoot,
          APPLICATION_DIRECTORY_NAME,
          'eccentric-agent.log'
        )
      );
    }
  );

  testPlatform(
    'places the session log file under sessions/<sessionId> and creates the directory',
    Platform.DARWIN,
    () => {
      const sessionId = createSessionId();
      const sessionDirectory = path.join(
        darwinAppRoot,
        APPLICATION_DIRECTORY_NAME,
        SESSION_DIRECTORY_NAME,
        sessionId
      );

      expect(getSessionLogFilePath(sessionId)).toBe(
        path.join(sessionDirectory, SESSION_LOG_FILE_NAME)
      );
      expect(mockFs.directories.has(sessionDirectory)).toBe(true);
    }
  );

  testPlatform(
    'creates the session directory only once across repeated calls',
    Platform.DARWIN,
    () => {
      const sessionId = createSessionId();

      const sessionDirectory = path.join(
        darwinAppRoot,
        APPLICATION_DIRECTORY_NAME,
        SESSION_DIRECTORY_NAME,
        sessionId
      );

      const first = getSessionLogFilePath(sessionId);
      const second = getSessionLogFilePath(sessionId);

      expect(second).toBe(first);
      expect(
        mockFs.mkdirSync.mock.calls.filter(
          ([directory]) => directory === sessionDirectory
        )
      ).toHaveLength(1);
    }
  );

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

  describe.each`
    platform            | envName            | envValue                                 | expectedRoot
    ${Platform.WINDOWS} | ${'APPDATA'}       | ${'C:\\Users\\tester\\AppData\\Roaming'} | ${path.join('C:\\Users\\tester\\AppData\\Roaming', APPLICATION_DIRECTORY_NAME)}
    ${Platform.LINUX}   | ${'XDG_DATA_HOME'} | ${'/xdg/data'}                           | ${path.join('/xdg/data', APPLICATION_DIRECTORY_NAME)}
    ${Platform.LINUX}   | ${'XDG_DATA_HOME'} | ${undefined}                             | ${path.join(TEST_HOME, '.local', 'share', APPLICATION_DIRECTORY_NAME)}
  `(
    'for platform $platform',
    ({ platform, envName, envValue, expectedRoot }) => {
      testPlatform(
        'resolves the app-data root from $envName on $platform',
        platform,
        () => {
          vi.stubEnv(envName, envValue);

          expect(getApplicationDirectory()).toBe(expectedRoot);
        }
      );
    }
  );
});

import os from 'node:os';
import { afterEach, describe, expect, vi } from 'vitest';
import { testPlatform } from './__testutils__';
import type { FilePath } from './fs';

import { Platform, getApplicationDataRoot, getPlatform } from './platform';

const POSIX_HOME = '/home/tester' as FilePath;
const WINDOWS_HOME = 'C:\\Users\\tester' as FilePath;

const platformDescriptor = Object.getOwnPropertyDescriptor(
  process,
  'platform'
) as PropertyDescriptor;

afterEach(() => {
  Object.defineProperty(process, 'platform', platformDescriptor);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('platform', () => {
  describe.each`
    platform    | expectedPlatform    | envName            | envValue                                 | homeDir         | expectedRoot
    ${'darwin'} | ${Platform.DARWIN}  | ${'XDG_DATA_HOME'} | ${undefined}                             | ${POSIX_HOME}   | ${'/home/tester/Library/Application Support'}
    ${'win32'}  | ${Platform.WINDOWS} | ${'APPDATA'}       | ${'C:\\Users\\tester\\AppData\\Roaming'} | ${WINDOWS_HOME} | ${'C:\\Users\\tester\\AppData\\Roaming'}
    ${'win32'}  | ${Platform.WINDOWS} | ${'APPDATA'}       | ${undefined}                             | ${WINDOWS_HOME} | ${'C:\\Users\\tester\\AppData\\Roaming'}
    ${'linux'}  | ${Platform.LINUX}   | ${'XDG_DATA_HOME'} | ${'/xdg/data'}                           | ${POSIX_HOME}   | ${'/xdg/data'}
    ${'linux'}  | ${Platform.LINUX}   | ${'XDG_DATA_HOME'} | ${undefined}                             | ${POSIX_HOME}   | ${'/home/tester/.local/share'}
  `(
    'for $expectedPlatform on $platform',
    ({
      platform,
      expectedPlatform,
      envName,
      envValue,
      homeDir,
      expectedRoot,
    }) => {
      testPlatform('resolves to app root', platform, () => {
        vi.spyOn(os, 'homedir').mockReturnValue(homeDir);
        vi.stubEnv(envName, envValue);

        expect(getPlatform()).toBe(expectedPlatform);
        expect(getApplicationDataRoot()).toBe(expectedRoot);
      });
    }
  );

  testPlatform('throws for unsupported platforms', Platform.UNKNOWN, () => {
    expect(getPlatform()).toBe(Platform.UNKNOWN);
    expect(() => getApplicationDataRoot()).toThrow('Unsupported platform');
  });
});

import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Platform, getApplicationDataRoot, getPlatform } from './platform';

const TEST_HOME = '/home/tester';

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
  vi.spyOn(os, 'homedir').mockReturnValue(TEST_HOME);
});

afterEach(() => {
  Object.defineProperty(process, 'platform', platformDescriptor);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('platform', () => {
  it.each`
    platform     | expectedPlatform    | envName            | envValue                                 | expectedRoot
    ${'darwin'}  | ${Platform.DARWIN}  | ${'XDG_DATA_HOME'} | ${undefined}                             | ${path.join(TEST_HOME, 'Library', 'Application Support')}
    ${'win32'}   | ${Platform.WINDOWS} | ${'APPDATA'}       | ${'C:\\Users\\tester\\AppData\\Roaming'} | ${'C:\\Users\\tester\\AppData\\Roaming'}
    ${'win32'}   | ${Platform.WINDOWS} | ${'APPDATA'}       | ${undefined}                             | ${path.join(TEST_HOME, 'AppData', 'Roaming')}
    ${'linux'}   | ${Platform.LINUX}   | ${'XDG_DATA_HOME'} | ${'/xdg/data'}                           | ${'/xdg/data'}
    ${'linux'}   | ${Platform.LINUX}   | ${'XDG_DATA_HOME'} | ${undefined}                             | ${path.join(TEST_HOME, '.local', 'share')}
    ${'freebsd'} | ${Platform.LINUX}   | ${'XDG_DATA_HOME'} | ${undefined}                             | ${path.join(TEST_HOME, '.local', 'share')}
  `(
    'resolves $expectedPlatform and app-data root $expectedRoot on $platform',
    ({ platform, expectedPlatform, envName, envValue, expectedRoot }) => {
      usePlatform(platform);
      vi.stubEnv(envName, envValue);

      expect(getPlatform()).toBe(expectedPlatform);
      expect(getApplicationDataRoot()).toBe(expectedRoot);
    }
  );
});

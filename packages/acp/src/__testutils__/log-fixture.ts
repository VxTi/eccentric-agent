import os from 'node:os';
import { vi } from 'vitest';
import { resetApplicationDirectoryCache } from '@eccentric-agent/core/src/app-dirs';
import { resetFakeFs } from '@eccentric-agent/utils/__testutils__/fake-fs';

const TEST_HOME_DIR = '/home/tester';

const platformDescriptor = Object.getOwnPropertyDescriptor(
  process,
  'platform'
) as PropertyDescriptor;

/** Pins app-directory resolution to a deterministic fake home and clears the
 *  fake filesystem between tests, so log assertions are isolated. */
export function useApplicationLogFixture(): void {
  resetFakeFs();
  resetApplicationDirectoryCache();
  vi.spyOn(os, 'homedir').mockReturnValue(TEST_HOME_DIR);
  Object.defineProperty(process, 'platform', {
    configurable: true,
    enumerable: true,
    value: 'darwin',
  });
}

export function teardownApplicationLogFixture(): void {
  Object.defineProperty(process, 'platform', platformDescriptor);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
}

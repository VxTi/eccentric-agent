import os from 'node:os';
import { vi } from 'vitest';
import {
  mockFilePath,
  resetMockFs,
  TEST_CWD,
} from '@eccentric-agent/utils/__testutils__/mock-fs';

const TEST_HOME_DIR = mockFilePath(TEST_CWD, '/home/tester');

const platformDescriptor = Object.getOwnPropertyDescriptor(
  process,
  'platform'
) as PropertyDescriptor;

/** Pins app-directory resolution to a deterministic mock home and clears the
 *  mock filesystem between tests, so log assertions are isolated. */
export async function useApplicationLogFixture(): Promise<void> {
  // Imported lazily so the setup file evaluating this fixture never pulls the
  // core barrel (and through it `ai`) before a test file's own `vi.mock('ai')`
  // is registered — core binds `streamText` at import time, so an early import
  // would freeze the root setup's mock over every test file's override.
  const { resetApplicationDirectoryCache } =
    await import('@eccentric-agent/core');
  resetMockFs();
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

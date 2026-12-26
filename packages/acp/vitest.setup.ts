import { afterEach, beforeEach, vi } from 'vitest';
import {
  teardownApplicationLogFixture,
  useApplicationLogFixture,
} from './src/__testutils__';

vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const { mockNodeFsModule } =
    await import('@eccentric-agent/utils/__testutils__/mock-fs');
  return mockNodeFsModule(actual);
});

beforeEach(useApplicationLogFixture);
afterEach(teardownApplicationLogFixture);

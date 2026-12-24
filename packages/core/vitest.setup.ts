import { vi } from 'vitest';

vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const { mockNodeFsModule } =
    await import('@eccentric-agent/utils/__testutils__/mock-fs');
  return mockNodeFsModule(actual);
});

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const { mockNodeFsPromisesModule } =
    await import('@eccentric-agent/utils/__testutils__/mock-fs');
  return mockNodeFsPromisesModule(actual);
});

import chalk from 'chalk';
import { vi } from 'vitest';

// Chalk auto-detects color support, so render output would differ between a
// TTY run and a CI run. Pin it off; tests that need escapes set chalk.level
// themselves.
chalk.level = 0;

// Every vitest config (the root vite.config.ts and every package's
// vitest.config.ts) loads this setup file, making it the single registration
// point for the fake-fs mock. Without it, tests exercising fs code would run
// against the real filesystem (a test once materialized a directory literally
// named `C:\Users\tester\AppData\Roaming` in the repo root that way), so any
// new vitest config must include this file in its setupFiles.
vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const { mockNodeFsModule } = await import(
    './packages/utils/src/__testutils__/mock-fs'
  );
  return mockNodeFsModule(actual);
});

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const { mockNodeFsPromisesModule } = await import(
    './packages/utils/src/__testutils__/mock-fs'
  );
  return mockNodeFsPromisesModule(actual);
});

vi.mock('ai', async importOriginal => {
  const actual = await importOriginal<typeof import('ai')>();

  return {
    ...actual,
    streamText: vi.fn(),
  };
});

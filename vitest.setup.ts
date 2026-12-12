import chalk from 'chalk';
import { vi } from 'vitest';

// Chalk auto-detects color support, so render output would differ between a
// TTY run and a CI run. Pin it off; tests that need escapes set chalk.level
// themselves.
chalk.level = 0;

vi.mock('ai', async importOriginal => {
  const actual = await importOriginal<typeof import('ai')>();

  return {
    ...actual,
    streamText: vi.fn(),
  };
});

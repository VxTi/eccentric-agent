import { vi } from 'vitest';

vi.mock('ai', async importOriginal => {
  const actual = await importOriginal<typeof import('ai')>();

  return {
    ...actual,
    streamText: vi.fn(),
  };
});

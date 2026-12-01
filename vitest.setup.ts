import { vi } from 'vitest';

vi.mock('ai', async importOriginal => {
  const actual = await importOriginal<typeof import('ai')>();

  return {
    ...actual,
    streamText: vi.fn(),
  };
});

vi.mock('./src/lib/state', async () => {
  return {
    store: {
      getState: () => ({
        agent: {
          messages: [],
          messageHistory: [],
        },
      }),
      dispatch: vi.fn(),
    },
    pushEntry: vi.fn(),
    setMessages: vi.fn(),
    pushMessageHistoryItem: vi.fn(),
  };
});

vi.mock('./skills/discovery', async () => {
  return { discoverSkillFiles: vi.fn() };
});

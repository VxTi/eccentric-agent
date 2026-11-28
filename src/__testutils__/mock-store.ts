import { vi } from 'vitest';

/** Shared mock singletons for `src/lib/state`. */
export const storeMocks = {
  dispatch: vi.fn(),
  pushEntry: vi.fn(),
  setMessages: vi.fn(),
};

/** The module shape handed to `vi.mock('.../state', ...)`. */
export function mockStateModule() {
  return {
    store: {
      getState: () => ({ agent: { messages: [] } }),
      dispatch: storeMocks.dispatch,
    },
    pushEntry: storeMocks.pushEntry,
    setMessages: storeMocks.setMessages,
  };
}

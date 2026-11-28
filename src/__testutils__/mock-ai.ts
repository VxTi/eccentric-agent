import type { StreamTextResult, LanguageModelResponseMetadata } from 'ai';
import { vi } from 'vitest';

export const streamTextMock = vi.fn();

export function mockAiModule(actual: typeof import('ai')): typeof import('ai') {
  return {
    ...actual,
    streamText: streamTextMock,
  };
}

/** A streamText result whose promises resolve immediately and carry nothing. */
export function fakeSuccessfulStream(
  responseMessages: LanguageModelResponseMetadata['messages'] = []
): StreamTextResult<any, any, any> {
  return {
    stream: (async function* emptyStream() {})(),
    steps: Promise.resolve([{ response: { messages: responseMessages } }]),
    finalStep: Promise.resolve({ usage: {} }),
  } as never;
}

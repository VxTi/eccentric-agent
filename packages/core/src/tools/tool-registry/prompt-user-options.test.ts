import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  emitEvent,
  EventName,
  subscribeEvent,
  unsubscribeEvent,
  type UserInputRequest,
} from '../../events/events';
// Deep import: this file is part of a vi.mock module graph, so it must not
// pull the whole __testutils__ barrel in.
import { mockSession } from '../../__testutils__/session-fixtures';
import { type SessionId } from '../../session/common';
import { createSessionId } from '../../session/session';
import { promptUserOptions } from './prompt-user-options';

const requestUserInputMock = vi.hoisted(() => vi.fn());
vi.mock('../../events/emitters/user-input', async importOriginal => {
  const actual =
    await importOriginal<typeof import('../../events/emitters/user-input')>();
  requestUserInputMock.mockImplementation(actual.requestUserInput);
  return { ...actual, requestUserInput: requestUserInputMock };
});

type HandleInput = Parameters<typeof promptUserOptions.handle>[0];
const input = {
  question: 'Which approach?',
  options: [
    { value: 'a', label: 'Option A' },
    { value: 'b', label: 'Option B' },
  ],
  selectMultiple: false,
};

const cancelStreaming = vi.fn();
const handleProps: Omit<HandleInput, 'input'> = {
  channel: {
    session: mockSession({ sessionId: 'test-session' as SessionId }),
  } as never,
  signal: new AbortController().signal,
  agent: { cancelStreaming } as never,
};

async function runTool(
  emitResponse: (channelId: string, sessionId: SessionId) => void
) {
  let channelId = '';
  let sessionId: SessionId = createSessionId();
  const capture = (event: CustomEvent<UserInputRequest>) => {
    channelId = event.detail.channelId;
    sessionId = event.detail.sessionId;
  };
  subscribeEvent(EventName.REQUEST_INPUT, capture);
  try {
    const pending = promptUserOptions.handle({
      input,
      ...handleProps,
    });
    emitResponse(channelId, sessionId);
    return await pending;
  } finally {
    unsubscribeEvent(EventName.REQUEST_INPUT, capture);
  }
}

describe('promptUserOptions', () => {
  afterEach(() => {
    handleProps.signal = new AbortController().signal;
    cancelStreaming.mockClear();
  });

  it('returns the selected id and label', async () => {
    const result = await runTool((channelId, sessionId) =>
      emitEvent(
        EventName.INPUT_RESPONSE,
        [{ value: 'a', label: 'Option A' }],
        channelId,
        sessionId
      )
    );

    expect(result).toMatchObject({
      ok: true,
      data: {
        data: {
          selectedOptions: [{ selectedId: 'a', selectedLabel: 'Option A' }],
        },
        context: { question: 'Which approach?' },
      },
    });
    expect(cancelStreaming).not.toHaveBeenCalled();
  });

  it('keeps raw free text in the result but sanitizes it in the output string', async () => {
    const result = await runTool((channelId, sessionId) =>
      emitEvent(
        EventName.INPUT_RESPONSE,
        [{ value: 'free-text', label: 'use `pnpm` here' }],
        channelId,
        sessionId
      )
    );

    if (!result.ok) throw new Error('expected a successful handle result');
    expect(result.data.data).toEqual({
      selectedOptions: [
        { selectedId: 'free-text', selectedLabel: 'use `pnpm` here' },
      ],
    });
    expect(
      promptUserOptions.outputToString({
        output: result.data.data,
        channel: handleProps.channel,
        context: { question: input.question },
        agent: handleProps.agent,
      })
    ).toBe("Which approach?:\n`use 'pnpm' here`");
  });

  it('leaves predefined option labels untouched', async () => {
    const result = await runTool((channelId, sessionId) =>
      emitEvent(
        EventName.INPUT_RESPONSE,
        [{ value: 'a', label: 'Option `A`' }],
        channelId,
        sessionId
      )
    );

    expect(result).toMatchObject({
      ok: true,
      data: {
        data: {
          selectedOptions: [{ selectedId: 'a', selectedLabel: 'Option `A`' }],
        },
      },
    });
  });

  it('interrupts the agent stream when the user cancels the dialog', async () => {
    const result = await runTool((channelId, sessionId) =>
      emitEvent(
        EventName.INPUT_RESPONSE,
        [{ cancelled: true }],
        channelId,
        sessionId
      )
    );

    expect(result).toEqual({
      ok: false,
      error: 'User cancelled the input request.',
    });
    expect(cancelStreaming).toHaveBeenCalledOnce();
  });

  it('returns an error result when the signal aborts', async () => {
    const controller = new AbortController();
    handleProps.signal = controller.signal;

    const pending = promptUserOptions.handle({
      input,
      ...handleProps,
    });
    controller.abort();
    const result = await pending;

    expect(result).toEqual({
      ok: false,
      error:
        'Cancelled: the agent stream was aborted while awaiting user input.',
    });
  });

  it('propagates non-abort failures from the input request', async () => {
    requestUserInputMock.mockRejectedValueOnce(new Error('listener crashed'));

    await expect(
      promptUserOptions.handle({ input, ...handleProps })
    ).rejects.toThrow('listener crashed');
  });

  it('rejects a response containing an undefined entry without crashing', async () => {
    const result = await runTool((channelId, sessionId) =>
      emitEvent(
        EventName.INPUT_RESPONSE,
        [undefined as never],
        channelId,
        sessionId
      )
    );

    expect(result).toEqual({
      ok: false,
      error: 'The input dialog returned an invalid selection.',
    });
    expect(cancelStreaming).not.toHaveBeenCalled();
  });
});

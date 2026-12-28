import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  emitEvent,
  EventName,
  subscribeEvent,
  unsubscribeEvent,
  type UserInputRequest,
} from '../../events/events';
import { requestUserInput } from '../../events/emitters/user-input';
import type { IAgent } from '../../agent-base';
import type { ToolContext } from '../common';
// Deep import: this file is part of a vi.mock module graph, so it must not
// pull the whole __testutils__ barrel in.
import { createSessionId, type SessionId } from '../../session/common';
import { createSessionEventEmitter } from '../../session/session-event-emitter';
import { mockToolContext } from '../../__testutils__/tool-fixtures';
import { promptUserOptions } from './prompt-user-options';

const requestUserInputMock = vi.hoisted(() => vi.fn());
vi.mock('../../events/emitters/user-input', async importOriginal => {
  const actual =
    await importOriginal<typeof import('../../events/emitters/user-input')>();
  requestUserInputMock.mockImplementation(actual.requestUserInput);
  return { ...actual, requestUserInput: requestUserInputMock };
});

const input = {
  question: 'Which approach?',
  options: [
    { value: 'a', label: 'Option A' },
    { value: 'b', label: 'Option B' },
  ],
  selectMultiple: false,
};

const interrupt = vi.fn();
const sessionId = createSessionId();
const eventEmitter = createSessionEventEmitter(sessionId);

const baseContext = mockToolContext({
  agent: { interrupt } as unknown as IAgent,
});

// The tool requests input through the host, so the fixture's host routes the
// request through this session's `requestUserInput` emitter.
const toolContext: ToolContext = {
  ...baseContext,
  host: {
    ...baseContext.host,
    sessionId,
    requestInput: (request, options) =>
      requestUserInput({
        ...request,
        sessionId,
        eventEmitter,
        signal: options.signal,
        timeoutMs: options.timeoutMs,
      }),
  },
};

async function runTool(
  emitResponse: (channelId: string, sessionId: SessionId) => void
) {
  let channelId = '';
  let responseSessionId: SessionId = createSessionId();
  const capture = (event: CustomEvent<UserInputRequest>) => {
    channelId = event.detail.channelId;
    responseSessionId = event.detail.sessionId;
  };
  subscribeEvent(EventName.REQUEST_INPUT, capture);
  try {
    const pending = promptUserOptions.handle({ input, toolContext });
    emitResponse(channelId, responseSessionId);
    return await pending;
  } finally {
    unsubscribeEvent(EventName.REQUEST_INPUT, capture);
  }
}

describe('promptUserOptions', () => {
  afterEach(() => {
    interrupt.mockClear();
  });

  it('returns the selected id and label', async () => {
    const result = await runTool((channelId, responseSessionId) =>
      emitEvent(
        EventName.INPUT_RESPONSE,
        [{ value: 'a', label: 'Option A' }],
        channelId,
        responseSessionId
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
    expect(interrupt).not.toHaveBeenCalled();
  });

  it('keeps raw free text in the result but sanitizes it in the output string', async () => {
    const result = await runTool((channelId, responseSessionId) =>
      emitEvent(
        EventName.INPUT_RESPONSE,
        [{ value: 'free-text', label: 'use `pnpm` here' }],
        channelId,
        responseSessionId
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
        toolContext,
        context: { question: input.question },
      })
    ).toBe("Which approach?:\n`use 'pnpm' here`");
  });

  it('leaves predefined option labels untouched', async () => {
    const result = await runTool((channelId, responseSessionId) =>
      emitEvent(
        EventName.INPUT_RESPONSE,
        [{ value: 'a', label: 'Option `A`' }],
        channelId,
        responseSessionId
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
    const result = await runTool((channelId, responseSessionId) =>
      emitEvent(
        EventName.INPUT_RESPONSE,
        [{ cancelled: true }],
        channelId,
        responseSessionId
      )
    );

    expect(result).toEqual({
      ok: false,
      error: 'User cancelled the input request.',
    });
    expect(interrupt).toHaveBeenCalledOnce();
  });

  it('returns an error result when the signal aborts', async () => {
    const controller = new AbortController();

    const pending = promptUserOptions.handle({
      input,
      toolContext: { ...toolContext, signal: controller.signal },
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
      promptUserOptions.handle({ input, toolContext })
    ).rejects.toThrow('listener crashed');
  });

  it('rejects a response containing an undefined entry without crashing', async () => {
    const result = await runTool((channelId, responseSessionId) =>
      emitEvent(
        EventName.INPUT_RESPONSE,
        [undefined as never],
        channelId,
        responseSessionId
      )
    );

    expect(result).toEqual({
      ok: false,
      error: 'The input dialog returned an invalid selection.',
    });
    expect(interrupt).not.toHaveBeenCalled();
  });
});

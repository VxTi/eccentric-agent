import { afterEach, describe, expect, it, vi } from 'vitest';
import { MessageType } from '@eccentric-agent/utils';
import {
  emitEvent,
  EventName,
  eventOn,
  subscribeEvent,
  unsubscribeEvent,
  type UserInputRequest,
} from '../events';
import { emitMessage } from './messaging';
import { emitReasoningState } from './reasoning';
import {
  emitContextUsageEvent,
  emitPrimaryStepUsage,
  emitResponseTokensEvent,
} from './token-usage';
import { requestUserInput } from './user-input';

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

/**
 * Collects the payload details of `name` that a consumer filtering on
 * `sessionId` would receive — the TUI's per-session filtering shape.
 */
function collectForSession<TDetail>(
  name: EventName,
  sessionId: string
): { received: TDetail[]; handler: ReturnType<typeof vi.fn> } {
  const received: TDetail[] = [];
  const handler = vi.fn(
    (event: { detail: TDetail & { sessionId: string } }) => {
      if (event.detail.sessionId === sessionId) received.push(event.detail);
    }
  );
  cleanups.push(eventOn(name, handler as never));
  return { received, handler };
}

describe('emitMessage', () => {
  it('stamps the given sessionId onto the AGENT_MESSAGE payload', () => {
    const mine = collectForSession<{ message: unknown; sessionId: string }>(
      EventName.AGENT_MESSAGE,
      'session-a'
    );
    const foreign = collectForSession<{ message: unknown; sessionId: string }>(
      EventName.AGENT_MESSAGE,
      'session-b'
    );

    emitMessage(
      { sessionId: 'session-a' },
      {
        type: MessageType.GENERIC,
        content: 'hello',
      }
    );

    expect(mine.handler).toHaveBeenCalledTimes(1);
    expect(mine.received).toEqual([
      {
        sessionId: 'session-a',
        message: {
          type: MessageType.GENERIC,
          content: 'hello',
          id: expect.any(String),
        },
      },
    ]);
    expect(foreign.handler).toHaveBeenCalledTimes(1);
    expect(foreign.received).toEqual([]);
  });
});

describe('emitReasoningState', () => {
  it('stamps the given sessionId onto the AGENT_REASONING payload', () => {
    const mine = collectForSession<{ sessionId: string; active: boolean }>(
      EventName.AGENT_REASONING,
      'session-a'
    );
    const foreign = collectForSession<{ sessionId: string; active: boolean }>(
      EventName.AGENT_REASONING,
      'session-b'
    );

    emitReasoningState({ sessionId: 'session-a' }, { active: true });

    expect(mine.received).toEqual([{ sessionId: 'session-a', active: true }]);
    expect(foreign.received).toEqual([]);
  });
});

describe('emitResponseTokensEvent', () => {
  it('stamps the given sessionId onto the RESPONSE_TOKENS payload', () => {
    const mine = collectForSession<{ sessionId: string; output: number }>(
      EventName.RESPONSE_TOKENS,
      'session-a'
    );

    emitResponseTokensEvent({ sessionId: 'session-a' }, { output: 5 });

    expect(mine.received).toEqual([{ sessionId: 'session-a', output: 5 }]);
  });
});

describe('emitContextUsageEvent', () => {
  it('stamps the given sessionId onto the CONTEXT_USAGE payload', () => {
    const mine = collectForSession<{
      sessionId: string;
      input: number;
      output: number;
    }>(EventName.CONTEXT_USAGE, 'session-a');

    emitContextUsageEvent({ sessionId: 'session-a' }, { input: 10, output: 4 });

    expect(mine.received).toEqual([
      { sessionId: 'session-a', input: 10, output: 4 },
    ]);
  });
});

describe('emitPrimaryStepUsage', () => {
  it('reports the step under the given sessionId on both usage events', () => {
    const tokens = collectForSession<{ sessionId: string; output: number }>(
      EventName.RESPONSE_TOKENS,
      'session-a'
    );
    const context = collectForSession<{
      sessionId: string;
      input: number;
      output: number;
    }>(EventName.CONTEXT_USAGE, 'session-a');
    const foreign = collectForSession<{ sessionId: string; output: number }>(
      EventName.RESPONSE_TOKENS,
      'session-b'
    );

    emitPrimaryStepUsage(
      { sessionId: 'session-a' },
      { inputTokens: 10, outputTokens: 4 }
    );

    expect(tokens.received).toEqual([{ sessionId: 'session-a', output: 4 }]);
    expect(context.received).toEqual([
      { sessionId: 'session-a', input: 10, output: 4 },
    ]);
    expect(foreign.received).toEqual([]);
  });
});

describe('requestUserInput', () => {
  const options = [{ label: 'Option A', value: 'a' }];

  function captureRequests(): UserInputRequest[] {
    const requests: UserInputRequest[] = [];
    const capture = (event: CustomEvent<UserInputRequest>): void => {
      requests.push(event.detail);
    };
    subscribeEvent(EventName.REQUEST_INPUT, capture);
    cleanups.push(() => unsubscribeEvent(EventName.REQUEST_INPUT, capture));
    return requests;
  }

  it('carries the sessionId on the REQUEST_INPUT payload', () => {
    const requests = captureRequests();

    void requestUserInput({
      session: { sessionId: 'session-a' },
      title: 'Pick one',
      options,
    });

    expect(requests).toEqual([
      {
        sessionId: 'session-a',
        title: 'Pick one',
        channelId: expect.any(String),
        options,
      },
    ]);
  });

  it('resolves a response that matches both channelId and sessionId', async () => {
    const requests = captureRequests();
    const pending = requestUserInput({
      session: { sessionId: 'session-a' },
      title: 'Pick one',
      options,
    });

    emitEvent(
      EventName.INPUT_RESPONSE,
      [{ label: 'Option A', value: 'a' }],
      requests[0]!.channelId,
      'session-a'
    );

    expect(await pending).toEqual([{ label: 'Option A', value: 'a' }]);
  });

  it("a response carrying another session's id cannot resolve the request", async () => {
    const requests = captureRequests();
    const pending = requestUserInput({
      session: { sessionId: 'session-a' },
      title: 'Pick one',
      options,
      timeoutMs: 25,
    });

    emitEvent(
      EventName.INPUT_RESPONSE,
      [{ label: 'Option A', value: 'a' }],
      requests[0]!.channelId,
      'session-b'
    );

    await expect(pending).rejects.toThrow(/timed out/);
  });

  it('a response for session B cannot resolve a request owned by session A', async () => {
    const requests = captureRequests();
    const option = { label: 'Option A', value: 'a' };
    const pendingA = requestUserInput({
      session: { sessionId: 'session-a' },
      title: 'Pick one',
      options,
      timeoutMs: 100,
    });
    const pendingB = requestUserInput({
      session: { sessionId: 'session-b' },
      title: 'Pick one',
      options,
      timeoutMs: 100,
    });
    let aSettled = false;
    let bSettled = false;
    void pendingA.then(() => {
      aSettled = true;
    });
    void pendingB.then(() => {
      bSettled = true;
    });

    emitEvent(
      EventName.INPUT_RESPONSE,
      [option],
      requests[1]!.channelId,
      'session-a'
    );
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(aSettled).toBe(false);
    expect(bSettled).toBe(false);

    emitEvent(
      EventName.INPUT_RESPONSE,
      [option],
      requests[0]!.channelId,
      'session-a'
    );
    emitEvent(
      EventName.INPUT_RESPONSE,
      [option],
      requests[1]!.channelId,
      'session-b'
    );

    expect(await pendingA).toEqual([option]);
    expect(await pendingB).toEqual([option]);
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { MessageType } from '@eccentric-agent/utils';
import type { SessionId } from '../../session/session';
import {
  emitEvent,
  EventName,
  eventOn,
  SubagentState,
  subscribeEvent,
  unsubscribeEvent,
  type UserInputRequest,
} from '../events';
import { mockSession } from '../../__testutils__';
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
  sessionId: SessionId
): { received: TDetail[]; handler: ReturnType<typeof vi.fn> } {
  const received: TDetail[] = [];
  const handler = vi.fn(
    (event: { detail: TDetail & { sessionId: SessionId } }) => {
      if (event.detail.sessionId === sessionId) received.push(event.detail);
    }
  );
  cleanups.push(eventOn(name, handler as never));
  return { received, handler };
}

describe('SessionEventEmitter.emitMessage', () => {
  it('stamps the session id and a message id onto the AGENT_MESSAGE payload', () => {
    const session = mockSession({ sessionId: 'session-a' as SessionId });
    const mine = collectForSession<{ message: unknown; sessionId: SessionId }>(
      EventName.AGENT_MESSAGE,
      'session-a' as SessionId
    );
    const foreign = collectForSession<{
      message: unknown;
      sessionId: SessionId;
    }>(EventName.AGENT_MESSAGE, 'session-b' as SessionId);

    session.eventEmitter.emitMessage({
      type: MessageType.GENERIC,
      content: 'hello',
    });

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

describe('SessionEventEmitter.emitRequestInput', () => {
  it('stamps the session id onto the REQUEST_INPUT payload', () => {
    const session = mockSession({ sessionId: 'session-a' as SessionId });
    const mine = collectForSession<{
      sessionId: SessionId;
      channelId: string;
    }>(EventName.REQUEST_INPUT, 'session-a' as SessionId);
    const foreign = collectForSession<{
      sessionId: SessionId;
      channelId: string;
    }>(EventName.REQUEST_INPUT, 'session-b' as SessionId);

    session.eventEmitter.emitRequestInput({
      channelId: 'channel-1',
      title: 'Pick one',
      options: [{ label: 'Option A', value: 'a' }],
    });

    expect(mine.handler).toHaveBeenCalledTimes(1);
    expect(mine.received).toEqual([
      {
        sessionId: 'session-a',
        channelId: 'channel-1',
        title: 'Pick one',
        options: [{ label: 'Option A', value: 'a' }],
      },
    ]);
    expect(foreign.handler).toHaveBeenCalledTimes(1);
    expect(foreign.received).toEqual([]);
  });
});

describe('SessionEventEmitter.emitReasoningState', () => {
  it('stamps the session id onto the AGENT_REASONING payload', () => {
    const session = mockSession({ sessionId: 'session-a' as SessionId });
    const mine = collectForSession<{ sessionId: SessionId; active: boolean }>(
      EventName.AGENT_REASONING,
      'session-a' as SessionId
    );
    const foreign = collectForSession<{
      sessionId: SessionId;
      active: boolean;
    }>(EventName.AGENT_REASONING, 'session-b' as SessionId);

    session.eventEmitter.emitReasoningState({ active: true });

    expect(mine.received).toEqual([{ sessionId: 'session-a', active: true }]);
    expect(foreign.received).toEqual([]);
  });
});

describe('SessionEventEmitter.emitReasoningDelta', () => {
  it('stamps the session id onto the AGENT_REASONING_DELTA payload', () => {
    const session = mockSession({ sessionId: 'session-a' as SessionId });
    const mine = collectForSession<{
      sessionId: SessionId;
      id: string;
      content: string;
    }>(EventName.AGENT_REASONING_DELTA, 'session-a' as SessionId);
    const foreign = collectForSession<{
      sessionId: SessionId;
      id: string;
      content: string;
    }>(EventName.AGENT_REASONING_DELTA, 'session-b' as SessionId);

    session.eventEmitter.emitReasoningDelta({ id: 'r1', content: 'thinking' });

    expect(mine.received).toEqual([
      { sessionId: 'session-a', id: 'r1', content: 'thinking' },
    ]);
    expect(foreign.received).toEqual([]);
  });
});

describe('SessionEventEmitter.emitResponseTokens', () => {
  it('stamps the session id onto the RESPONSE_TOKENS payload', () => {
    const session = mockSession({ sessionId: 'session-a' as SessionId });
    const mine = collectForSession<{ sessionId: SessionId; output: number }>(
      EventName.RESPONSE_TOKENS,
      'session-a' as SessionId
    );
    const foreign = collectForSession<{ sessionId: SessionId; output: number }>(
      EventName.RESPONSE_TOKENS,
      'session-b' as SessionId
    );

    session.eventEmitter.emitResponseTokens({ output: 5 });

    expect(mine.received).toEqual([{ sessionId: 'session-a', output: 5 }]);
    expect(foreign.received).toEqual([]);
  });
});

describe('SessionEventEmitter.emitContextUsage', () => {
  it('stamps the session id onto the CONTEXT_USAGE payload', () => {
    const session = mockSession({ sessionId: 'session-a' as SessionId });
    const mine = collectForSession<{
      sessionId: SessionId;
      input: number;
      output: number;
    }>(EventName.CONTEXT_USAGE, 'session-a' as SessionId);
    const foreign = collectForSession<{
      sessionId: SessionId;
      input: number;
      output: number;
    }>(EventName.CONTEXT_USAGE, 'session-b' as SessionId);

    session.eventEmitter.emitContextUsage({ input: 10, output: 4 });

    expect(mine.received).toEqual([
      { sessionId: 'session-a', input: 10, output: 4 },
    ]);
    expect(foreign.received).toEqual([]);
  });
});

describe('SessionEventEmitter.emitSubagentState', () => {
  it('stamps the child session id onto the SUBAGENT payload and keeps the caller-supplied parentSessionId', () => {
    const session = mockSession({ sessionId: 'session-a' as SessionId });
    const mine = collectForSession<{
      sessionId: SessionId;
      parentsessionId: SessionId;
      state: SubagentState;
    }>(EventName.SUBAGENT, 'session-a' as SessionId);
    const foreign = collectForSession<{
      sessionId: SessionId;
      parentsessionId: SessionId;
      state: SubagentState;
    }>(EventName.SUBAGENT, 'session-b' as SessionId);

    session.eventEmitter.emitSubagentState({
      parentSessionId: 'session-parent' as SessionId,
      toolCallId: 'call-1',
      title: 'Task',
      description: 'goal',
      state: SubagentState.RUNNING,
    });

    expect(mine.received).toEqual([
      {
        sessionId: 'session-a',
        parentSessionId: 'session-parent',
        toolCallId: 'call-1',
        title: 'Task',
        description: 'goal',
        state: SubagentState.RUNNING,
      },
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
      session: mockSession({ sessionId: 'session-a' as SessionId }),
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
      session: mockSession({ sessionId: 'session-a' as SessionId }),
      title: 'Pick one',
      options,
    });

    emitEvent(
      EventName.INPUT_RESPONSE,
      [{ label: 'Option A', value: 'a' }],
      requests[0]!.channelId,
      'session-a' as SessionId
    );

    expect(await pending).toEqual([{ label: 'Option A', value: 'a' }]);
  });

  it('rejects a response carrying another session id', async () => {
    const requests = captureRequests();
    const pending = requestUserInput({
      session: mockSession({ sessionId: 'session-a' as SessionId }),
      title: 'Pick one',
      options,
      timeoutMs: 25,
    });

    emitEvent(
      EventName.INPUT_RESPONSE,
      [{ label: 'Option A', value: 'a' }],
      requests[0]!.channelId,
      'session-b' as SessionId
    );

    await expect(pending).rejects.toThrow(/timed out/);
  });

  it('does not let a response for session A resolve a request owned by session B', async () => {
    const requests = captureRequests();
    const option = { label: 'Option A', value: 'a' };
    const pendingA = requestUserInput({
      session: mockSession({ sessionId: 'session-a' as SessionId }),
      title: 'Pick one',
      options,
      timeoutMs: 100,
    });
    const pendingB = requestUserInput({
      session: mockSession({ sessionId: 'session-b' as SessionId }),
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
      'session-a' as SessionId
    );
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(aSettled).toBe(false);
    expect(bSettled).toBe(false);

    emitEvent(
      EventName.INPUT_RESPONSE,
      [option],
      requests[0]!.channelId,
      'session-a' as SessionId
    );
    emitEvent(
      EventName.INPUT_RESPONSE,
      [option],
      requests[1]!.channelId,
      'session-b' as SessionId
    );

    expect(await pendingA).toEqual([option]);
    expect(await pendingB).toEqual([option]);
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { MessageType } from '@eccentric-agent/utils';
import { createSessionId } from '../../session';
import { type SessionId } from '../../session/common';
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
import { scheduler } from 'node:timers/promises';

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
    const sessionId = createSessionId();
    const session = mockSession({ sessionId });
    const mine = collectForSession<{ message: unknown; sessionId: SessionId }>(
      EventName.AGENT_MESSAGE,
      sessionId
    );

    const foreignSessionId = createSessionId();
    const foreign = collectForSession<{
      message: unknown;
      sessionId: SessionId;
    }>(EventName.AGENT_MESSAGE, foreignSessionId);

    session.eventEmitter.emitMessage({
      type: MessageType.GENERIC,
      content: 'hello',
    });

    expect(mine.handler).toHaveBeenCalledTimes(1);
    expect(mine.received).toEqual([
      {
        sessionId,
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
    const sessionId = createSessionId();
    const foreignSessionId = createSessionId();

    const session = mockSession({ sessionId });
    const mine = collectForSession<{
      sessionId: SessionId;
      channelId: string;
    }>(EventName.REQUEST_INPUT, sessionId);
    const foreign = collectForSession<{
      sessionId: SessionId;
      channelId: string;
    }>(EventName.REQUEST_INPUT, foreignSessionId);

    session.eventEmitter.emitRequestInput({
      channelId: 'channel-1',
      title: 'Pick one',
      options: [{ label: 'Option A', value: 'a' }],
    });

    expect(mine.handler).toHaveBeenCalledTimes(1);
    expect(mine.received).toEqual([
      {
        sessionId,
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
    const sessionId = createSessionId();
    const foreignSessionId = createSessionId();

    const session = mockSession({ sessionId });
    const mine = collectForSession<{ sessionId: SessionId; active: boolean }>(
      EventName.AGENT_REASONING,
      sessionId
    );
    const foreign = collectForSession<{
      sessionId: SessionId;
      active: boolean;
    }>(EventName.AGENT_REASONING, foreignSessionId);

    session.eventEmitter.emitReasoningState({ active: true });

    expect(mine.received).toEqual([{ sessionId, active: true }]);
    expect(foreign.received).toEqual([]);
  });
});

describe('SessionEventEmitter.emitReasoningDelta', () => {
  it('stamps the session id onto the AGENT_REASONING_DELTA payload', () => {
    const sessionId = createSessionId();
    const foreignSessionId = createSessionId();

    const session = mockSession({ sessionId });
    const mine = collectForSession<{
      sessionId: SessionId;
      id: string;
      content: string;
    }>(EventName.AGENT_REASONING_DELTA, sessionId);
    const foreign = collectForSession<{
      sessionId: SessionId;
      id: string;
      content: string;
    }>(EventName.AGENT_REASONING_DELTA, foreignSessionId);

    session.eventEmitter.emitReasoningDelta({ id: 'r1', content: 'thinking' });

    expect(mine.received).toEqual([
      { sessionId, id: 'r1', content: 'thinking' },
    ]);
    expect(foreign.received).toEqual([]);
  });
});

describe('SessionEventEmitter.emitResponseTokens', () => {
  it('stamps the session id onto the RESPONSE_TOKENS payload', () => {
    const sessionId = createSessionId();
    const foreignSessionId = createSessionId();

    const session = mockSession({ sessionId });
    const mine = collectForSession<{ sessionId: SessionId; output: number }>(
      EventName.RESPONSE_TOKENS,
      sessionId
    );
    const foreign = collectForSession<{ sessionId: SessionId; output: number }>(
      EventName.RESPONSE_TOKENS,
      foreignSessionId
    );

    session.eventEmitter.emitResponseTokens({ output: 5 });

    expect(mine.received).toEqual([{ sessionId, output: 5 }]);
    expect(foreign.received).toEqual([]);
  });
});

describe('SessionEventEmitter.emitContextUsage', () => {
  it('stamps the session id onto the CONTEXT_USAGE payload', () => {
    const sessionId = createSessionId();
    const foreignSessionId = createSessionId();

    const session = mockSession({ sessionId });
    const mine = collectForSession<{
      sessionId: SessionId;
      input: number;
      output: number;
    }>(EventName.CONTEXT_USAGE, sessionId);
    const foreign = collectForSession<{
      sessionId: SessionId;
      input: number;
      output: number;
    }>(EventName.CONTEXT_USAGE, foreignSessionId);

    session.eventEmitter.emitContextUsage({ input: 10, output: 4 });

    expect(mine.received).toEqual([{ sessionId, input: 10, output: 4 }]);
    expect(foreign.received).toEqual([]);
  });
});

describe('SessionEventEmitter.emitSubagentState', () => {
  it('stamps the child session id onto the SUBAGENT payload and keeps the caller-supplied parentSessionId', () => {
    const sessionId = createSessionId();
    const foreignSessionId = createSessionId();
    const parentSessionId = createSessionId();

    const session = mockSession({ sessionId });
    const mine = collectForSession<{
      sessionId: SessionId;
      parentSessionId: SessionId;
      state: SubagentState;
    }>(EventName.SUBAGENT, sessionId);
    const foreign = collectForSession<{
      sessionId: SessionId;
      parentSessionId: SessionId;
      state: SubagentState;
    }>(EventName.SUBAGENT, foreignSessionId);

    session.eventEmitter.emitSubagentState({
      parentSessionId,
      toolCallId: 'call-1',
      title: 'Task',
      description: 'goal',
      state: SubagentState.RUNNING,
    });

    expect(mine.received).toEqual([
      {
        sessionId,
        parentSessionId,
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
    const sessionId = createSessionId();

    void requestUserInput({
      session: mockSession({ sessionId }),
      title: 'Pick one',
      options,
    });

    expect(requests).toEqual([
      {
        sessionId,
        title: 'Pick one',
        channelId: expect.any(String),
        options,
      },
    ]);
  });

  it('resolves a response that matches both channelId and sessionId', async () => {
    const requests = captureRequests();
    const sessionId = createSessionId();
    const pending = requestUserInput({
      session: mockSession({ sessionId }),
      title: 'Pick one',
      options,
    });

    emitEvent(
      EventName.INPUT_RESPONSE,
      [{ label: 'Option A', value: 'a' }],
      requests[0]!.channelId,
      sessionId
    );

    expect(await pending).toEqual([{ label: 'Option A', value: 'a' }]);
  });

  it('rejects a response carrying another session id', async () => {
    const requests = captureRequests();
    const sessionId = createSessionId();
    const foreignSessionId = createSessionId();
    const pending = requestUserInput({
      session: mockSession({ sessionId }),
      title: 'Pick one',
      options,
      timeoutMs: 25,
    });

    emitEvent(
      EventName.INPUT_RESPONSE,
      [{ label: 'Option A', value: 'a' }],
      requests[0]!.channelId,
      foreignSessionId
    );

    await expect(pending).rejects.toThrow(/timed out/);
  });

  it('does not let a response for session A resolve a request owned by session B', async () => {
    const requests = captureRequests();
    const option = { label: 'Option A', value: 'a' };

    const sessionAId = createSessionId();
    const sessionBId = createSessionId();

    const pendingA = requestUserInput({
      session: mockSession({ sessionId: sessionAId }),
      title: 'Pick one',
      options,
      timeoutMs: 100,
    });
    const pendingB = requestUserInput({
      session: mockSession({ sessionId: sessionBId }),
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
      sessionAId
    );

    await scheduler.yield();

    expect(aSettled).toBe(false);
    expect(bSettled).toBe(false);

    emitEvent(
      EventName.INPUT_RESPONSE,
      [option],
      requests[0]!.channelId,
      sessionAId
    );
    emitEvent(
      EventName.INPUT_RESPONSE,
      [option],
      requests[1]!.channelId,
      sessionBId
    );

    expect(await pendingA).toEqual([option]);
    expect(await pendingB).toEqual([option]);
  });
});

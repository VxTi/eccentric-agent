import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModelMessage } from 'ai';
import * as ai from 'ai';
import { createAgent, mockSuccessfulStream } from '../__testutils__';
import {
  fakeFs,
  resetFakeFs,
} from '@eccentric-agent/utils/__testutils__/fake-fs';
import { type Agent } from '../agent';
import { AgentEvents } from '../agent-base';
import { type ContextStore } from '../context-store';
import {
  type Message,
  MessageType,
  type UserMessage,
} from '@eccentric-agent/utils';

vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const { fakeNodeFsModule } =
    await import('@eccentric-agent/utils/__testutils__/fake-fs');
  return fakeNodeFsModule(actual);
});

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const { fakeNodeFsPromisesModule } =
    await import('@eccentric-agent/utils/__testutils__/fake-fs');
  return fakeNodeFsPromisesModule(actual);
});

vi.mock('fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('fs/promises')>();
  const { fakeNodeFsPromisesModule } =
    await import('@eccentric-agent/utils/__testutils__/fake-fs');
  return fakeNodeFsPromisesModule(actual);
});

const streamTextMock = vi.spyOn(ai, 'streamText');
const discoverSkillFilesMock = vi.hoisted(() => vi.fn());

vi.mock('../skills/discovery', () => ({
  discoverSkillFiles: discoverSkillFilesMock,
}));

vi.mock('../system-prompt', () => ({
  constructSystemPrompt: vi.fn(() => Promise.resolve('test system prompt')),
  constructSkillStateReminder: vi.fn(() => null),
}));

const fixtureDir = '/agent-rag-test';

beforeEach(() => {
  resetFakeFs();
  fakeFs.files.set(
    `${fixtureDir}/notes.md`,
    'wombat husbandry notes\nthe counter increments each day'
  );
});

afterEach(() => {
  streamTextMock.mockReset();
  discoverSkillFilesMock.mockReset();
});

function contextOf(agent: Agent): ContextStore {
  return (agent as unknown as { _context: ContextStore })._context;
}

function payloadOf(callIndex: number): { messages: ModelMessage[] } {
  return streamTextMock.mock.calls[callIndex]?.[0] as unknown as {
    messages: ModelMessage[];
  };
}

function messageOf(callIndex: number): ModelMessage {
  const { messages } = payloadOf(callIndex);
  return messages[messages.length - 1] as ModelMessage;
}

function partsOf(message: ModelMessage): { text?: string }[] {
  return message.content as unknown as { text?: string }[];
}

function collectEmitted(agent: Agent): Message[] {
  const emitted: Message[] = [];
  agent.on(AgentEvents.MESSAGE_DELTA, (message: Message) =>
    emitted.push(message)
  );
  return emitted;
}

function userMessagesOf(emitted: Message[]): UserMessage[] {
  return emitted.filter((m): m is UserMessage => m.type === MessageType.USER);
}

describe('Agent lexical RAG', () => {
  it('attaches retrieved excerpts to the message sent to the model', async () => {
    streamTextMock.mockImplementation(() => mockSuccessfulStream());
    const agent = createAgent(fixtureDir);

    await agent.submitMessage('how does the counter work', {
      referencedFiles: ['notes.md'],
    });

    const message = messageOf(0);
    expect(Array.isArray(message.content)).toBe(true);
    expect(partsOf(message)).toHaveLength(2);
    expect(partsOf(message)[0]?.text).toBe('how does the counter work');
    expect(partsOf(message)[1]?.text).toContain('<attached-file-context>');
    expect(partsOf(message)[1]?.text).toContain('notes.md (lines 1-2):');
  });

  it('keeps the stored context free of the attached excerpts', async () => {
    streamTextMock.mockImplementation(() => mockSuccessfulStream());
    const agent = createAgent(fixtureDir);

    await agent.submitMessage('how does the counter work', {
      referencedFiles: ['notes.md'],
    });

    const messages = contextOf(agent).messages;
    expect(messages).toHaveLength(1);
    expect(messages[0]?.role).toBe('user');
    expect(messages[0]?.content).toBe('how does the counter work');
  });

  it('sends a plain message when the referenced file cannot be read', async () => {
    streamTextMock.mockImplementation(() => mockSuccessfulStream());
    const agent = createAgent(fixtureDir);

    await agent.submitMessage('what about the counter', {
      referencedFiles: ['missing.md'],
    });

    const message = messageOf(0);
    expect(message.content).toBe('what about the counter');
  });

  it('computes excerpts for a queued message when the queue drains it', async () => {
    const agent = createAgent(fixtureDir);
    const queueSizes: number[] = [];
    agent.on(AgentEvents.MESSAGE_QUEUE_SIZE_CHANGE, (count: number) =>
      queueSizes.push(count)
    );
    streamTextMock.mockImplementation(() => {
      if (streamTextMock.mock.calls.length === 1) {
        void agent.submitMessage('and the wombat', {
          referencedFiles: ['notes.md'],
        });
      }
      return mockSuccessfulStream();
    });

    await agent.submitMessage('how does the counter work', {
      referencedFiles: ['notes.md'],
    });

    expect(streamTextMock).toHaveBeenCalledTimes(2);
    expect(queueSizes).toEqual([1, 0]);

    const queued = messageOf(1);
    expect(Array.isArray(queued.content)).toBe(true);
    expect(partsOf(queued)[0]?.text).toBe('and the wombat');
    expect(partsOf(queued)[1]?.text).toContain('<attached-file-context>');

    // The earlier turn's excerpts do not ride along on the next request.
    const { messages } = payloadOf(1);
    expect(messages[1]?.content).toBe('how does the counter work');
  });

  it('marks the user message with the attached files once excerpts attach', async () => {
    streamTextMock.mockImplementation(() => mockSuccessfulStream());
    const agent = createAgent(fixtureDir);
    const emitted = collectEmitted(agent);

    await agent.submitMessage('how does the counter work', {
      referencedFiles: ['notes.md'],
    });

    const userMessages = userMessagesOf(emitted);
    expect(userMessages).toHaveLength(2);
    expect(userMessages[0]?.attachedFiles).toBeUndefined();
    expect(userMessages[1]?.id).toBe(userMessages[0]?.id);
    expect(userMessages[1]?.attachedFiles).toEqual(['notes.md']);
    expect(userMessages[1]?.content).toBe('how does the counter work');
  });

  it('leaves the user message unmarked when nothing could be attached', async () => {
    streamTextMock.mockImplementation(() => mockSuccessfulStream());
    const agent = createAgent(fixtureDir);
    const emitted = collectEmitted(agent);

    await agent.submitMessage('what about the counter', {
      referencedFiles: ['missing.md'],
    });

    for (const message of userMessagesOf(emitted)) {
      expect(message.attachedFiles).toBeUndefined();
    }
  });
});

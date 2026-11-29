import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type GenericMessage,
  type Message,
  MessageType,
} from '../types/messages';
import { createAgent } from '@__testutils__/agent-fixtures';
import { type Agent } from './agent';
import { AgentEvents, StatusFlag } from './agent-base';
import type { ContextStore } from './context-store';

const generateTextMock = vi.hoisted(() => vi.fn());

vi.mock('./inference', async importOriginal => ({
  ...(await importOriginal<typeof import('./inference')>()),
  generateText: generateTextMock,
}));

const discoverSkillFilesMock = vi.hoisted(() => vi.fn());

vi.mock('./skills/discovery', () => ({
  discoverSkillFiles: discoverSkillFilesMock,
}));

vi.mock('./system-prompt', () => ({
  constructSystemPrompt: vi.fn(() => Promise.resolve('test system prompt')),
  constructSkillStateReminder: vi.fn(() => null),
}));

function contextOf(agent: Agent): ContextStore {
  return (agent as unknown as { _context: ContextStore })._context;
}

afterEach(() => {
  generateTextMock.mockReset();
  discoverSkillFilesMock.mockReset();
});

describe('Agent.compact', () => {
  it('replaces the conversation history with a single compaction notice carrying the summary', async () => {
    generateTextMock.mockResolvedValue({ summary: 'The user wants a pony.' });
    const agent = createAgent();
    contextOf(agent).appendUserMessage('hello');

    await agent.compact();

    const messages = contextOf(agent).messages;
    const [notice] = messages;
    expect(messages).toHaveLength(1);
    expect(notice?.role).toBe('user');
    expect(notice?.content).toContain('The user wants a pony.');
  });

  it('sets and clears the compacting status flag around the summarization', async () => {
    generateTextMock.mockResolvedValue({ summary: 'summary' });
    const agent = createAgent();

    const pending = agent.compact();
    expect(agent.status.has(StatusFlag.COMPACTING_CONTEXT)).toBe(true);
    await pending;

    expect(agent.status.has(StatusFlag.COMPACTING_CONTEXT)).toBe(false);
  });

  it('reports the failure and flags it when summarization rejects', async () => {
    generateTextMock.mockRejectedValue(new Error('summarizer down'));
    const agent = createAgent();
    const deltas: Message[] = [];
    agent.on(AgentEvents.MESSAGE_DELTA, message => deltas.push(message));

    await agent.compact();

    expect(agent.status.has(StatusFlag.COMPACTING_CONTEXT_FAILED)).toBe(true);
    expect(agent.status.has(StatusFlag.COMPACTING_CONTEXT)).toBe(false);
    const failure = deltas.find(
      (message): message is GenericMessage =>
        message.type === MessageType.GENERIC && message.failure === true
    );
    expect(failure?.content).toContain('Context compaction failed');
  });

  it('notifies the user that the conversation was summarized', async () => {
    generateTextMock.mockResolvedValue({ summary: 'summary' });
    const agent = createAgent();
    const deltas: Message[] = [];
    agent.on(AgentEvents.MESSAGE_DELTA, message => deltas.push(message));

    await agent.compact();

    expect(deltas.some(message => message.content.includes('summarized'))).toBe(
      true
    );
  });
});

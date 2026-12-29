import {
  type ClientContext,
  type TextContent,
  type UpdateSessionNotification,
} from '@agentclientprotocol/sdk/experimental/v2';
import { type SessionId } from '@eccentric-agent/core';
import { type Message, MessageType } from '@eccentric-agent/utils';
import { describe, expect, it, vi } from 'vitest';
import { initializeV2, newSession } from '../__testutils__';
import { makeAcpV2Harness } from '../__testutils__/acp-fixtures';

type StateUpdateUpdate = Extract<
  UpdateSessionNotification['update'],
  { sessionUpdate: 'state_update' }
>;

function stateUpdatesOf(
  updates: UpdateSessionNotification[],
  sessionId: SessionId
): StateUpdateUpdate[] {
  return updates
    .filter(update => update.sessionId === sessionId)
    .map(update => update.update)
    .filter(
      (update): update is StateUpdateUpdate =>
        update.sessionUpdate === 'state_update'
    );
}

/** The insertion ack resolves before the turn finishes: the turn's last
 *  update is its final idle snapshot, so waiting for it keeps assertions
 *  about the turn's traffic deterministic. */
async function awaitTurnEnd(
  updates: UpdateSessionNotification[],
  sessionId: SessionId
): Promise<void> {
  await vi.waitFor(() =>
    expect(stateUpdatesOf(updates, sessionId).at(-1)?.state).toBe('idle')
  );
}

async function prompt(
  agent: ClientContext,
  updates: UpdateSessionNotification[],
  sessionId: SessionId
): Promise<void> {
  await agent.request('session/prompt', {
    sessionId,
    prompt: [{ type: 'text', text: 'hi' }],
  });
  await awaitTurnEnd(updates, sessionId);
}

type MessageChunkUpdate = Extract<
  UpdateSessionNotification['update'],
  { sessionUpdate: 'agent_message_chunk' }
>;

// The v2 union keeps unknown future variants with index signatures, which
// defeats narrowing on the discriminants; these casts name the variants the
// agent actually sends.
function textChunksOf(updates: UpdateSessionNotification[]): string[] {
  return updates.flatMap(update => {
    if (update.update.sessionUpdate !== 'agent_message_chunk') return [];
    const chunk = update.update as MessageChunkUpdate;
    if (chunk.content.type !== 'text') return [];
    return [(chunk.content as TextContent).text];
  });
}

type NoticeUpdate = Extract<
  UpdateSessionNotification['update'],
  { sessionUpdate: 'notice' }
>;

function noticesOf(updates: UpdateSessionNotification[]): NoticeUpdate[] {
  return updates
    .filter(update => update.update.sessionUpdate === 'notice')
    .map(update => update.update as NoticeUpdate);
}

type CompactionUpdateNotification = Extract<
  UpdateSessionNotification['update'],
  { sessionUpdate: 'compaction_update' }
>;

function compactionUpdatesOf(
  updates: UpdateSessionNotification[]
): CompactionUpdateNotification[] {
  return updates
    .filter(update => update.update.sessionUpdate === 'compaction_update')
    .map(update => update.update as CompactionUpdateNotification);
}

describe('ACP notices', () => {
  it('sends a compaction failure as an error notice', async () => {
    const { agent, updates, close } = makeAcpV2Harness({
      mock: { compaction: 'failed' },
    });

    await initializeV2(agent);
    const sessionId = await newSession(agent);
    await prompt(agent, updates, sessionId);

    expect(noticesOf(updates)).toEqual([
      {
        sessionUpdate: 'notice',
        severity: 'error',
        title: 'Context compaction failed: boom',
      },
    ]);
    expect(textChunksOf(updates)).toEqual([]);
    close();
  });

  it('never forwards a generic message as agent_message_chunk', async () => {
    const interruption: Message = {
      type: MessageType.GENERIC,
      id: 'interrupt-1',
      content: 'Interrupted',
    };
    const { agent, updates, close } = makeAcpV2Harness({
      mock: {
        script: ['Hello', ', ', 'world'],
        noise: [interruption],
      },
    });

    await initializeV2(agent);
    const sessionId = await newSession(agent);
    await prompt(agent, updates, sessionId);

    expect(textChunksOf(updates)).toEqual(['Hello', ', ', 'world']);
    expect(noticesOf(updates)).toEqual([
      { sessionUpdate: 'notice', severity: 'info', title: 'Interrupted' },
    ]);
    close();
  });

  it('forwards a generic notice only once even when re-emitted', async () => {
    const notice: Message = {
      type: MessageType.GENERIC,
      id: 'notice-1',
      content: 'mind the gap',
    };
    const { agent, updates, close } = makeAcpV2Harness({
      mock: { noise: [notice, notice] },
    });

    await initializeV2(agent);
    const sessionId = await newSession(agent);
    await prompt(agent, updates, sessionId);

    expect(noticesOf(updates)).toEqual([
      { sessionUpdate: 'notice', severity: 'info', title: 'mind the gap' },
    ]);
    close();
  });
});

describe('ACP compaction updates', () => {
  it('reports compaction start and end as compaction_update', async () => {
    const { agent, updates, close } = makeAcpV2Harness({
      mock: { compaction: 'succeeded' },
    });

    await initializeV2(agent);
    const sessionId = await newSession(agent);
    await prompt(agent, updates, sessionId);

    const compactionUpdates = compactionUpdatesOf(updates);
    expect(compactionUpdates.map(update => update.status)).toEqual([
      'in_progress',
      'completed',
    ]);
    expect(
      new Set(compactionUpdates.map(update => update.compactionId)).size
    ).toBe(1);
    // The compaction notice itself streams as a notice now, not as text.
    expect(textChunksOf(updates)).toEqual([]);
    expect(noticesOf(updates)).toContainEqual({
      sessionUpdate: 'notice',
      severity: 'info',
      title:
        'Context window nearing capacity — earlier conversation summarized.',
    });
    close();
  });

  it('reports a failed compaction with the failed status and error details', async () => {
    const { agent, updates, close } = makeAcpV2Harness({
      mock: { compaction: 'failed' },
    });

    await initializeV2(agent);
    const sessionId = await newSession(agent);
    await prompt(agent, updates, sessionId);

    const compactionUpdates = compactionUpdatesOf(updates);
    expect(compactionUpdates.map(update => update.status)).toEqual([
      'in_progress',
      'failed',
    ]);
    expect(compactionUpdates[1]?.error).toBe('Context compaction failed');
    close();
  });
});

import {
  type ClientContext,
  type PlanEntry,
  type PlanUpdate,
  type UpdateSessionNotification,
} from '@agentclientprotocol/sdk/experimental/v2';
import type { SessionId } from '@eccentric-agent/core';
import { DeferredTaskStatus } from '@eccentric-agent/utils';
import { describe, expect, it, vi } from 'vitest';
import { initializeV2, newSession } from '../__testutils__';
import { makeAcpV2Harness } from '../__testutils__/acp-fixtures';

/** The plan updates this agent sends are always `items` plans. */
type ItemsPlanUpdate = Extract<PlanUpdate['plan'], { type: 'items' }>;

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

function planUpdatesOf(
  updates: UpdateSessionNotification[]
): Array<
  UpdateSessionNotification & { update: PlanUpdate & { plan: ItemsPlanUpdate } }
> {
  return updates.filter(
    (
      update
    ): update is UpdateSessionNotification & {
      update: PlanUpdate & { plan: ItemsPlanUpdate };
    } => update.update.sessionUpdate === 'plan_update'
  );
}

function planRemovalsOf(updates: UpdateSessionNotification[]) {
  return updates
    .filter(update => update.update.sessionUpdate === 'plan_removed')
    .map(update => update.update);
}

function entry(
  goal: string,
  status: PlanEntry['status'],
  content = goal
): PlanEntry {
  return { content, priority: 'medium', status };
}

const GOAL_A = 'Rename the symbol in every caller';
const GOAL_B = 'Run the test suite and repair failures';

describe('ACP plan updates', () => {
  it('maps a deferred-task sequence to full-snapshot plan updates in order', async () => {
    const { agent, updates, close } = makeAcpV2Harness({
      mock: {
        deferred: [
          {
            a: { goal: GOAL_A, status: DeferredTaskStatus.PENDING },
            b: { goal: GOAL_B, status: DeferredTaskStatus.PENDING },
          },
          {
            a: { goal: GOAL_A, status: DeferredTaskStatus.RUNNING },
            b: { goal: GOAL_B, status: DeferredTaskStatus.PENDING },
          },
          {
            a: { goal: GOAL_A, status: DeferredTaskStatus.SUCCEEDED },
            b: { goal: GOAL_B, status: DeferredTaskStatus.RUNNING },
          },
          {
            a: { goal: GOAL_A, status: DeferredTaskStatus.SUCCEEDED },
            b: { goal: GOAL_B, status: DeferredTaskStatus.SUCCEEDED },
          },
        ],
      },
    });

    await initializeV2(agent);
    const sessionId = await newSession(agent);
    await prompt(agent, updates, sessionId);

    const planUpdates = planUpdatesOf(updates);
    expect(planUpdates).toHaveLength(4);
    for (const update of planUpdates) {
      expect(update.sessionId).toBe(sessionId);
      expect(update.update.plan.type).toBe('items');
    }
    expect(planUpdates.map(update => update.update.plan.entries)).toEqual([
      [entry(GOAL_A, 'pending'), entry(GOAL_B, 'pending')],
      [entry(GOAL_A, 'in_progress'), entry(GOAL_B, 'pending')],
      [entry(GOAL_A, 'completed'), entry(GOAL_B, 'in_progress')],
      [entry(GOAL_A, 'completed'), entry(GOAL_B, 'completed')],
    ]);
    // One delegate batch is one board: every snapshot of the batch addresses
    // the same planId, and the settled board is removed by that id.
    expect(planUpdates.map(update => update.update.plan.planId)).toEqual([
      'deferred-batch',
      'deferred-batch',
      'deferred-batch',
      'deferred-batch',
    ]);
    expect(planRemovalsOf(updates)).toEqual([
      { sessionUpdate: 'plan_removed', planId: 'deferred-batch' },
    ]);
    close();
  });

  it('removes a board a cancelled turn leaves open', async () => {
    const { agent, updates, close } = makeAcpV2Harness({
      mock: {
        deferred: [
          {
            a: { goal: GOAL_A, status: DeferredTaskStatus.PENDING },
            b: { goal: GOAL_B, status: DeferredTaskStatus.PENDING },
          },
        ],
        hold: true,
      },
    });

    await initializeV2(agent);
    const sessionId = await newSession(agent);
    await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'hi' }],
    });
    await vi.waitFor(() => expect(planUpdatesOf(updates)).toHaveLength(1));
    await agent.notify('session/cancel', { sessionId });
    await awaitTurnEnd(updates, sessionId);

    expect(planRemovalsOf(updates)).toEqual([
      { sessionUpdate: 'plan_removed', planId: 'deferred-batch' },
    ]);
    close();
  });

  it('maps a failed task to completed with its report in the content', async () => {
    const report = 'Skipped: a task it depends on failed.';
    const { agent, updates, close } = makeAcpV2Harness({
      mock: {
        deferred: [
          {
            a: {
              goal: GOAL_A,
              status: DeferredTaskStatus.FAILED,
              report,
            },
            b: { goal: GOAL_B, status: DeferredTaskStatus.SUCCEEDED },
          },
        ],
      },
    });

    await initializeV2(agent);
    const sessionId = await newSession(agent);
    await prompt(agent, updates, sessionId);

    const planUpdates = planUpdatesOf(updates);
    expect(planUpdates).toHaveLength(1);
    expect(planUpdates[0]?.update.plan.entries).toEqual([
      entry(GOAL_A, 'completed', `${GOAL_A} — ${report}`),
      entry(GOAL_B, 'completed'),
    ]);
    expect(planRemovalsOf(updates)).toEqual([
      { sessionUpdate: 'plan_removed', planId: 'deferred-batch' },
    ]);
    close();
  });
});

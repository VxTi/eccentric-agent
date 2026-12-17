import type {
  AgentContext,
  ClientSessionCapabilities,
  PlanCapabilities,
  SessionUpdate,
  ToolCallContent,
} from '@agentclientprotocol/sdk';
import {
  delegateTask,
  type ReasoningDelta,
  type Session,
  type SubagentState,
} from '@eccentric-agent/core';
import { type Message, MessageType } from '@eccentric-agent/utils';
import { isNonEmptyString } from '@vxti/typed';
import {
  type ForwardMessageState,
  forwardMessage,
  notifyThoughtChunk,
  unseenSuffix,
} from './update-mapper';

/** Everything the child-session forwarder needs: it presents each delegated
 *  task as its own child session under `session` (the parent). */
export interface SubagentForwardState {
  client: AgentContext;
  session: Session;
  track: (notification: Promise<void>) => void;
  /** Mirrored onto the children: a child's GENERIC notices become `notice`
   *  updates exactly like the parent's. */
  sessionCapabilities?: ClientSessionCapabilities;
  planCapability?: PlanCapabilities;
}

/** One announced child session and its private mapping state. */
interface ChildRecord {
  sessionId: string;
  forwardState: ForwardMessageState;
  reasoning: Map<string, number>;
}

/** The children announced for one delegating tool execution, keyed by the
 *  execution's tool-call id — the id the delegation link update is addressed
 *  to. */
interface DelegateRecord {
  toolCallId: string;
  childIds: Set<string>;
  settledIds: Set<string>;
  announced: boolean;
}

export interface SubagentForwarder {
  /** Whether a parent-session message must still be forwarded: `false` when
   *  the forwarder consumed it — a flattened child copy that would duplicate
   *  the child session's own updates. */
  forwardsParentMessage: (message: Message) => boolean;
  /** Presents parent-announced child lifecycle state: the first sight of a
   *  child announces it (running) and links it to the delegating tool call;
   *  settling reports idle with the stop reason. */
  onSubagentState: (state: SubagentState) => void;
  /** Maps a child's messages through the same mapper the parent uses —
   *  text, thoughts, tool calls and plans all carry the child session id. */
  onChildMessage: (sessionId: string, message: Message) => void;
  /** Maps a child's reasoning deltas onto child-session thought chunks. */
  onChildReasoning: (sessionId: string, delta: ReasoningDelta) => void;
  /** Whether the session id belongs to a child announced for this parent. */
  isChildSession: (sessionId: string) => boolean;
  /** Resolves once every announced child has reported its terminal state, or
   *  after `timeoutMs` — used on an aborted turn so the children's late
   *  `idle` updates still reach the client before the turn's listeners
   *  detach. */
  settle: (timeoutMs: number) => Promise<void>;
}

export function createSubagentForwarder(
  state: SubagentForwardState
): SubagentForwarder {
  const { client, session, track } = state;
  const children = new Map<string, ChildRecord>();
  const delegates = new Map<string, DelegateRecord>();
  const settleWaiters: Array<() => void> = [];

  const allSettled = (): boolean =>
    [...delegates.values()].every(
      delegate =>
        delegate.childIds.size > 0 &&
        delegate.settledIds.size >= delegate.childIds.size
    );

  const forwardsParentMessage = (message: Message): boolean =>
    !(
      message.type === MessageType.TOOL_CALL &&
      isNonEmptyString(message.childSessionId)
    );

  const onSubagentState = (detail: SubagentState): void => {
    let delegate = delegates.get(detail.toolCallId);
    if (!delegate) {
      delegate = {
        toolCallId: detail.toolCallId,
        childIds: new Set(),
        settledIds: new Set(),
        announced: false,
      };
      delegates.set(detail.toolCallId, delegate);
    }

    if (detail.state === 'running') {
      track(notifySubagentState(client, session, detail));
      if (!children.has(detail.sessionId)) {
        children.set(detail.sessionId, {
          sessionId: detail.sessionId,
          forwardState: {
            client,
            session: { sessionId: detail.sessionId } as Session,
            track,
            forwarded: new Map<string, number>(),
            announcedToolCalls: new Set<string>(),
            sessionCapabilities: state.sessionCapabilities,
            planCapability: state.planCapability,
          },
          reasoning: new Map<string, number>(),
        });
      }
      delegate.childIds.add(detail.sessionId);
      track(notifyDelegateCall(client, session, delegate));
      return;
    }

    delegate.settledIds.add(detail.sessionId);
    track(notifySubagentState(client, session, detail));
    if (
      delegate.childIds.size > 0 &&
      delegate.settledIds.size >= delegate.childIds.size
    ) {
      track(notifyDelegateCall(client, session, delegate));
    }
    if (allSettled()) settleWaiters.splice(0).forEach(resolve => resolve());
  };

  const settle = (timeoutMs: number): Promise<void> =>
    new Promise(resolve => {
      if (allSettled()) return resolve();
      let finished = false;
      const finish = (): void => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(finish, timeoutMs);
      settleWaiters.push(finish);
    });

  const onChildMessage = (sessionId: string, message: Message): void => {
    const child = children.get(sessionId);
    if (!child) return;
    forwardMessage(message, child.forwardState);
  };

  const onChildReasoning = (sessionId: string, delta: ReasoningDelta): void => {
    const child = children.get(sessionId);
    if (!child) return;
    const text = unseenSuffix(child.reasoning, delta.id, delta.content);
    if (text.length === 0) return;
    track(
      notifyThoughtChunk(client, child.forwardState.session, delta.id, text)
    );
  };

  const isChildSession = (sessionId: string): boolean =>
    children.has(sessionId);

  return {
    forwardsParentMessage,
    onSubagentState,
    onChildMessage,
    onChildReasoning,
    isChildSession,
    settle,
  };
}

async function notifySubagentState(
  client: AgentContext,
  session: Session,
  detail: SubagentState
): Promise<void> {
  const update: SessionUpdate = {
    sessionUpdate: 'subagent_update',
    sessionId: detail.sessionId,
    title: detail.title,
    description: detail.description,
    state:
      detail.state === 'running'
        ? { state: 'running' }
        : {
            state: 'idle',
            ...(detail.stopReason === undefined
              ? {}
              : { stopReason: detail.stopReason }),
          },
  };
  await client.notify('session/update', {
    sessionId: session.sessionId,
    update,
  });
}

/** The delegation link: the delegating tool call carries one `session`
 *  content block per announced child, and completes once every child has. */
async function notifyDelegateCall(
  client: AgentContext,
  session: Session,
  delegate: DelegateRecord
): Promise<void> {
  const content: ToolCallContent[] = [...delegate.childIds].map(sessionId => ({
    type: 'session',
    sessionId,
  }));
  const settled =
    delegate.childIds.size > 0 &&
    delegate.settledIds.size >= delegate.childIds.size;
  const update: SessionUpdate = delegate.announced
    ? {
        sessionUpdate: 'tool_call_update',
        toolCallId: delegate.toolCallId,
        status: settled ? 'completed' : 'in_progress',
        content,
      }
    : {
        sessionUpdate: 'tool_call',
        toolCallId: delegate.toolCallId,
        name: delegateTask.name,
        kind: delegateTask.acpKind ?? 'other',
        title: delegateTask.name,
        status: 'in_progress',
        content,
      };
  delegate.announced = true;
  await client.notify('session/update', {
    sessionId: session.sessionId,
    update,
  });
}

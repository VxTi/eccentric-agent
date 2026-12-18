import {
  type ReasoningDelta,
  type Session,
  type SubagentState,
} from '@eccentric-agent/core';
import { type Message } from '@eccentric-agent/utils';
import { isNotNil } from '@vxti/typed';
import { AcpStopReason } from './types';
import {
  type DelegateToolCall,
  type ForwardMessageState,
  forwardMessage,
  type SessionStateSnapshot,
  type SubagentAnnouncement,
  takeUnseenSuffix,
  type UpdateSink,
} from './update-mapper';

/** Connection-lifetime registry of announced child sessions, grouped by the
 *  parent that announced them: the ACP handlers answer requests that name a
 *  child as their version prescribes, and `session/close` drops the closed
 *  parent's entries so its forgotten children stop answering as children. */
export class ChildSessionRegistry {
  private readonly _childrenByParent = new Map<string, Set<string>>();

  /** Registers a child under the parent that announced it. */
  public register(parentSessionId: string, childSessionId: string): void {
    const children = this._childrenByParent.get(parentSessionId);
    if (isNotNil(children)) {
      children.add(childSessionId);
      return;
    }
    this._childrenByParent.set(parentSessionId, new Set([childSessionId]));
  }

  public isChildSession(sessionId: string): boolean {
    return [...this._childrenByParent.values()].some(children =>
      children.has(sessionId)
    );
  }

  /** Forgets every child of `parentSessionId` — the `session/close` sweep. */
  public removeParent(parentSessionId: string): void {
    this._childrenByParent.delete(parentSessionId);
  }

  public clear(): void {
    this._childrenByParent.clear();
  }
}

/** Everything the child-session forwarder needs: it presents each delegated
 *  task as its own child session under `session` (the parent). `childSessions`
 *  is the connection-lifetime registry the ACP handlers consult; the
 *  forwarder registers every child it announces. */
export interface SubagentForwardState {
  sink: UpdateSink;
  session: Session;
  track: (notification: Promise<void>) => void;
  childSessions: ChildSessionRegistry;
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
  /** Presents parent-announced child lifecycle state: the first sight of a
   *  child announces it (running) and links it to the delegating tool call;
   *  settling reports idle with the stop reason. */
  onSubagentState: (state: SubagentState) => void;
  /** Maps a child's messages through the same routing the parent uses —
   *  text, thoughts, tool calls and plans all carry the child session id. */
  onChildMessage: (sessionId: string, message: Message) => void;
  /** Maps a child's reasoning deltas onto child-session thought chunks. */
  onChildReasoning: (sessionId: string, delta: ReasoningDelta) => void;
  /** Whether the session id belongs to a child announced for this parent. */
  isChildSession: (sessionId: string) => boolean;
  /** Resolves once every announced child has reported its terminal state, or
   *  after `timeoutMs` — used on an aborted turn so the children's late
   *  idle updates still reach the client before the turn's listeners
   *  detach. */
  settle: (timeoutMs: number) => Promise<void>;
}

/** Whether every child a delegating execution announced has settled. */
function isDelegateSettled(delegate: DelegateRecord): boolean {
  return (
    delegate.childIds.size > 0 &&
    delegate.settledIds.size >= delegate.childIds.size
  );
}

export function createSubagentForwarder(
  state: SubagentForwardState
): SubagentForwarder {
  const { childSessions, session, sink, track } = state;
  const children = new Map<string, ChildRecord>();
  const delegates = new Map<string, DelegateRecord>();
  const settleWaiters: Array<() => void> = [];

  const allSettled = (): boolean =>
    [...delegates.values()].every(isDelegateSettled);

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
    const snapshot = toStateSnapshot(detail);
    const announcement: SubagentAnnouncement = {
      sessionId: detail.sessionId,
      title: detail.title,
      description: detail.description,
      state: snapshot,
    };

    if (detail.state === 'running') {
      // Core mints the child id once per sub-agent (AgentBase's sessionId), so
      // every snapshot of a child carries the same id — register it once.
      childSessions.register(session.sessionId, detail.sessionId);
      // The parent's association mirror leads, then the child reports its own
      // snapshot. Both notifications are issued before any await, so the
      // announce still precedes the child's own state update and all of its
      // traffic on the wire.
      track(sink.notifySubagentState(session, announcement));
      track(sink.notifyState({ sessionId: detail.sessionId }, snapshot));
      if (!children.has(detail.sessionId)) {
        children.set(detail.sessionId, {
          sessionId: detail.sessionId,
          forwardState: {
            sink,
            track,
            session: { sessionId: detail.sessionId },
            forwarded: new Map<string, number>(),
            announcedToolCalls: new Set<string>(),
            openPlans: new Set<string>(),
          },
          reasoning: new Map<string, number>(),
        });
      }
      delegate.childIds.add(detail.sessionId);
      track(sink.notifyDelegateToolCall(session, toDelegateToolCall(delegate)));
      delegate.announced = true;
      return;
    }

    delegate.settledIds.add(detail.sessionId);
    // The child's terminal updates precede this event (core emits them before
    // settling), so the child's idle snapshot follows its final traffic; the
    // parent mirror is issued alongside it.
    track(sink.notifySubagentState(session, announcement));
    track(sink.notifyState({ sessionId: detail.sessionId }, snapshot));
    if (isDelegateSettled(delegate)) {
      track(sink.notifyDelegateToolCall(session, toDelegateToolCall(delegate)));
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
    const text = takeUnseenSuffix(child.reasoning, delta.id, delta.content);
    if (text.length === 0) return;
    track(sink.notifyThoughtChunk(child.forwardState.session, delta.id, text));
  };

  const isChildSession = (sessionId: string): boolean =>
    children.has(sessionId);

  return {
    onSubagentState,
    onChildMessage,
    onChildReasoning,
    isChildSession,
    settle,
  };
}

/** The delegation link's neutral presentation state for the sink. */
function toDelegateToolCall(delegate: DelegateRecord): DelegateToolCall {
  return {
    toolCallId: delegate.toolCallId,
    childSessionIds: [...delegate.childIds],
    announced: delegate.announced,
    settled: isDelegateSettled(delegate),
  };
}

/** Maps core's sub-agent lifecycle event onto the version-neutral snapshot
 *  the parent's mirror and the child's own snapshot share. */
function toStateSnapshot(detail: SubagentState): SessionStateSnapshot {
  if (detail.state === 'running') return { state: 'running' };
  const stopReason = toStopReason(detail.stopReason);
  return stopReason === undefined
    ? { state: 'idle' }
    : { state: 'idle', stopReason };
}

function toStopReason(
  stopReason: SubagentState['stopReason']
): AcpStopReason | undefined {
  switch (stopReason) {
    case 'end_turn':
      return AcpStopReason.END_TURN;
    case 'cancelled':
      return AcpStopReason.CANCELLED;
    case 'error':
      return AcpStopReason.ERROR;
    default:
      return undefined;
  }
}

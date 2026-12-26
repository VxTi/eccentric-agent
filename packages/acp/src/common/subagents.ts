import {
  type StreamMessageDelta,
  type Session,
  SubagentState,
  type SubagentStateChangeEventDetails,
  SubagentStopReason,
} from '@eccentric-agent/core';
import type { Message } from '@eccentric-agent/utils';
import { isNil, isNotNil } from '@vxti/typed';
import { AcpStopReason } from './types';
import {
  type DelegateToolCall,
  forwardMessage,
  type ForwardMessageState,
  type SessionStateSnapshot,
  type SubagentAnnouncement,
  takeUnseenSuffix,
  type UpdateSession,
  type UpdateSink,
} from './update-sink';

type SessionId = string & {};

/** Connection-lifetime registry of announced child sessions, grouped by the
 *  parent that announced them: the ACP handlers answer requests that name a
 *  child as their version prescribes, and `session/close` drops the closed
 *  parent's entries so its forgotten children stop answering as children. */
export class ChildSessionRegistry {
  private readonly _childrenByParent = new Map<SessionId, Set<SessionId>>();

  public register(parentSessionId: SessionId, childSessionId: SessionId): void {
    const children = this._childrenByParent.get(parentSessionId);
    if (isNotNil(children)) {
      children.add(childSessionId);
      return;
    }
    this._childrenByParent.set(parentSessionId, new Set([childSessionId]));
  }

  public isChildSession(sessionId: SessionId): boolean {
    return this._childrenByParent
      .values()
      .some(children => children.has(sessionId));
  }

  /** Forgets every child of `parentSessionId` — the `session/close` sweep. */
  public removeParent(parentSessionId: SessionId): void {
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

interface ChildRecord {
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
  /** Presents parent-announced child lifecycle state, linked to the
   *  delegating tool call so the client can follow the delegation. */
  onSubagentState: (state: SubagentStateChangeEventDetails) => void;
  onChildMessage: (sessionId: SessionId, message: Message) => void;
  onChildReasoning: (sessionId: SessionId, delta: StreamMessageDelta) => void;
  isChildSession: (sessionId: SessionId) => boolean;
  /** Resolves once every announced child has reported its terminal state, or
   *  after `timeoutMs` — used on an aborted turn so the children's late
   *  idle updates still reach the client before the turn's listeners
   *  detach. */
  settle: (timeoutMs: number) => Promise<void>;
}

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
  const children = new Map<SessionId, ChildRecord>();
  const delegates = new Map<string, DelegateRecord>();
  const settleWaiters: Array<() => void> = [];

  // A child session has no `Session` object: its updates are addressed by id
  // and borrow the parent session's logger.
  const childSession = (sessionId: SessionId): UpdateSession => ({
    id: sessionId,
    logger: session.logger,
  });

  const isEveryDelegateSettled = (): boolean =>
    delegates.values().every(isDelegateSettled);

  const onSubagentState = (detail: SubagentStateChangeEventDetails): void => {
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

    if (detail.state === SubagentState.RUNNING) {
      // Core mints the child id once per sub-agent (AgentBase's sessionId), so
      // every snapshot of a child carries the same id — register it once.
      childSessions.register(session.id, detail.sessionId);
      // The parent's association mirror leads, then the child reports its own
      // snapshot. Both notifications are issued before any await, so the
      // announce still precedes the child's own state update and all of its
      // traffic on the wire.
      track(sink.notifySubagentState(session.id, announcement));
      track(sink.notifyState(detail.sessionId, snapshot));
      if (!children.has(detail.sessionId)) {
        children.set(detail.sessionId, {
          forwardState: {
            sink,
            track,
            session: childSession(detail.sessionId),
            forwarded: new Map<string, number>(),
            announcedToolCalls: new Set<string>(),
            openPlans: new Set<string>(),
          },
          reasoning: new Map<string, number>(),
        });
      }
      delegate.childIds.add(detail.sessionId);
      track(
        sink.notifyDelegateToolCall(session.id, toDelegateToolCall(delegate))
      );
      delegate.announced = true;
      return;
    }

    delegate.settledIds.add(detail.sessionId);
    // The child's terminal updates precede this event (core emits them before
    // settling), so the child's idle snapshot follows its final traffic; the
    // parent mirror is issued alongside it.
    track(sink.notifySubagentState(session.id, announcement));
    track(sink.notifyState(detail.sessionId, snapshot));
    if (isDelegateSettled(delegate)) {
      track(
        sink.notifyDelegateToolCall(session.id, toDelegateToolCall(delegate))
      );
    }
    if (isEveryDelegateSettled()) {
      settleWaiters.splice(0).forEach(resolve => resolve());
    }
  };

  const settle = (timeoutMs: number): Promise<void> =>
    new Promise(resolve => {
      if (isEveryDelegateSettled()) return resolve();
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

  const onChildMessage = (sessionId: SessionId, message: Message): void => {
    const child = children.get(sessionId);
    if (!child) return;
    forwardMessage(message, child.forwardState);
  };

  const onChildReasoning = (
    sessionId: SessionId,
    delta: StreamMessageDelta
  ): void => {
    const child = children.get(sessionId);
    if (!child) return;
    const text = takeUnseenSuffix(child.reasoning, delta.id, delta.content);
    if (text.length === 0) return;
    track(
      sink.notifyThoughtChunk(child.forwardState.session.id, delta.id, text)
    );
  };

  const isChildSession = (sessionId: SessionId): boolean =>
    children.has(sessionId);

  return {
    onSubagentState,
    onChildMessage,
    onChildReasoning,
    isChildSession,
    settle,
  };
}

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
function toStateSnapshot(
  detail: SubagentStateChangeEventDetails
): SessionStateSnapshot {
  if (detail.state === SubagentState.RUNNING) return { state: 'running' };
  const stopReason = toAcpStopReason(detail.stopReason);

  return isNil(stopReason) ? { state: 'idle' } : { state: 'idle', stopReason };
}

function toAcpStopReason(
  stopReason?: SubagentStopReason
): AcpStopReason | undefined {
  switch (stopReason) {
    case SubagentStopReason.END_TURN:
      return AcpStopReason.END_TURN;
    case SubagentStopReason.CANCELLED:
      return AcpStopReason.CANCELLED;
    case SubagentStopReason.ERROR:
      return AcpStopReason.ERROR;
    default:
      return undefined;
  }
}

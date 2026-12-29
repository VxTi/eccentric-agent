import type { Message } from '@eccentric-agent/utils';
import type { ChildSessionRegistry } from './child-session-registry';
import { isNotNil } from '@vxti/typed';
import {
  type Session,
  type SessionId,
  type StreamMessageDelta,
  SubagentState,
  type SubagentStateChangeEventDetails,
  SubagentStopReason,
} from '@eccentric-agent/core';
import { AcpStopReason } from '../types';
import {
  type DelegateToolCall,
  type ForwardMessageState,
  type SessionStateSnapshot,
  type SubagentAnnouncement,
  type UpdateSink,
  forwardMessage,
  takeUnseenSuffix,
} from '../update-sink';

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
  childIds: Set<SessionId>;
  settledIds: Set<SessionId>;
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
  const parentSessionId = session.id;
  const children = new Map<SessionId, ChildRecord>();
  const delegates = new Map<string, DelegateRecord>();
  const settleWaiters: Array<() => void> = [];

  const isEveryDelegateSettled = (): boolean =>
    delegates.values().every(isDelegateSettled);

  const onSubagentState = (detail: SubagentStateChangeEventDetails): void => {
    const { sessionId, toolCallId } = detail;
    let delegate = delegates.get(toolCallId);
    if (!delegate) {
      delegate = {
        toolCallId,
        childIds: new Set(),
        settledIds: new Set(),
        announced: false,
      };
      delegates.set(toolCallId, delegate);
    }
    const snapshot = toStateSnapshot(detail);
    const announcement: SubagentAnnouncement = {
      sessionId,
      title: detail.title,
      description: detail.description,
      state: snapshot,
    };

    if (detail.state === SubagentState.RUNNING) {
      // Core mints the child id once per sub-agent (AbstractAgent's sessionId), so
      // every snapshot of a child carries the same id — register it once.
      childSessions.register(parentSessionId, sessionId);
      // The parent's association mirror leads, then the child reports its own
      // snapshot. Both notifications are issued before any await, so the
      // announce still precedes the child's own state update and all of its
      // traffic on the wire.
      track(sink.notifySubagentState(parentSessionId, announcement));
      track(sink.notifyState(sessionId, snapshot));
      if (!children.has(sessionId)) {
        children.set(sessionId, {
          forwardState: {
            sink,
            track,
            sessionId,
            forwarded: new Map<string, number>(),
            announcedToolCalls: new Set<string>(),
            openPlans: new Set<string>(),
          },
          reasoning: new Map<string, number>(),
        });
      }
      delegate.childIds.add(sessionId);
      track(
        sink.notifyDelegateToolCall(
          parentSessionId,
          toDelegateToolCall(delegate)
        )
      );
      delegate.announced = true;
      return;
    }

    delegate.settledIds.add(sessionId);
    // The child's terminal updates precede this event (core emits them before
    // settling), so the child's idle snapshot follows its final traffic; the
    // parent mirror is issued alongside it.
    track(sink.notifySubagentState(parentSessionId, announcement));
    track(sink.notifyState(sessionId, snapshot));
    if (isDelegateSettled(delegate)) {
      track(
        sink.notifyDelegateToolCall(
          parentSessionId,
          toDelegateToolCall(delegate)
        )
      );
    }
    if (isEveryDelegateSettled()) {
      settleWaiters.forEach(resolve => resolve());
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

  const onChildMessage = (
    childSessionId: SessionId,
    message: Message
  ): void => {
    const child = children.get(childSessionId);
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
      sink.notifyThoughtChunk(child.forwardState.sessionId, delta.id, text)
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
    childSessionIds: delegate.childIds.values().toArray(),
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

  return {
    state: 'idle',
    ...(isNotNil(stopReason) ? { stopReason } : {}),
  };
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

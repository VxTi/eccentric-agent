import type { SessionId } from '@eccentric-agent/core';
import { isNotNil } from '@vxti/typed';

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

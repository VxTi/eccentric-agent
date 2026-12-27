import type { Fn } from '@eccentric-agent/utils';
import type { AcpClient } from './acp-client';
import type { ElicitationCapability } from './types';
import {
  createAgentInstance,
  SessionManager,
  type Session,
  type AgentInstanceFactory,
  type Logger,
  createGlobalLogger,
  type SessionId,
} from '@eccentric-agent/core';
import { isNotNil, type Nullable } from '@vxti/typed';
import { SessionPromptRegistry } from './prompt-registry';
import { ChildSessionRegistry } from './subagents';

export interface EngineConnection {
  readonly signal: AbortSignal;
  close(error?: unknown): void;
}

interface AcpConnection {
  connection: EngineConnection;
  adapter: AcpClient;
}

export interface AgentEngineParams {
  agentInstanceFactory?: AgentInstanceFactory;
}

/** The version-neutral engine every protocol adapter runs on. Adapters
 *  register their version's handlers over it and translate the turns'
 *  neutral update stream through their `UpdateSink`. */
export class AgentEngine {
  public readonly sessions: SessionManager;
  public readonly prompts = new Map<SessionId, SessionPromptRegistry>();
  /** Child sessions announced on this connection, grouped by the parent that
   *  announced them. The handlers consult it because v2 answers every
   *  non-cancel request that names a child with `-32602` — also after the
   *  child's delegating turn has ended, which is why the registry outlives
   *  the turn. */
  public readonly childSessions = new ChildSessionRegistry();
  /** The adapter identity tells a second client (same adapter) from the
   *  router's version-switch candidate route (other adapter). */
  private activeConnection?: Nullable<AcpConnection>;
  private onConnectionAbort?: Nullable<Fn>;
  private _elicitationCapability?: ElicitationCapability;
  public readonly globalLogger: Logger;

  constructor(params: AgentEngineParams = {}) {
    this.sessions = new SessionManager(
      params.agentInstanceFactory ?? createAgentInstance
    );
    this.globalLogger = createGlobalLogger();
  }

  public get elicitationCapability(): ElicitationCapability | undefined {
    return this._elicitationCapability;
  }

  /** Accepts a connection under the single-connection policy: a second live
   *  connection from the same adapter is refused, while one from the *other*
   *  adapter can only be the dual-stack router's repeat-initialize candidate
   *  route, which supersedes the live connection. */
  public attachConnection(
    connection: EngineConnection,
    adapter: AcpClient
  ): void {
    const previous = this.activeConnection;
    if (isNotNil(previous) && !previous.connection.signal.aborted) {
      if (previous.adapter === adapter) {
        this.refuseConnection(connection);
        return;
      }
      this.supersedeConnection(previous);
    }
    this.activateConnection(connection, adapter);
  }

  private refuseConnection(connection: EngineConnection): void {
    this.globalLogger.log(
      'connection refused: this agent serves a single client connection'
    );
    connection.close(
      new Error('ACP: this agent serves a single client connection')
    );
  }

  private activateConnection(
    connection: EngineConnection,
    adapter: AcpClient
  ): void {
    this.activeConnection = { connection, adapter };
    this._elicitationCapability = undefined;
    this.childSessions.clear();
    const onConnectionAbort = (): void => {
      this.sessions.teardownAll();
      this.activeConnection = undefined;
      this._elicitationCapability = undefined;
      this.childSessions.clear();
    };
    connection.signal.addEventListener('abort', onConnectionAbort, {
      once: true,
    });
    this.onConnectionAbort = onConnectionAbort;
  }

  /** Hands the connection over to a router candidate route: sessions do not
   *  survive a version switch (router contract). The superseded connection
   *  is not closed here — the router retires its route after the candidate's
   *  initialize succeeds, and closing a not-yet-retired route's input would
   *  end the whole routed connection. */
  private supersedeConnection(previous: AcpConnection): void {
    if (isNotNil(this.onConnectionAbort)) {
      previous.connection.signal.removeEventListener(
        'abort',
        this.onConnectionAbort
      );
      this.onConnectionAbort = undefined;
    }
    this.sessions.teardownAll();
    this.activeConnection = undefined;
  }

  public captureElicitationCapability(
    capability: ElicitationCapability | undefined
  ): void {
    this._elicitationCapability = capability;
  }

  public close(): void {
    this.activeConnection?.connection.close();
  }

  /** On teardown, prompts received but never inserted are answered with
   *  `-32800`. */
  public ensurePromptRegistry(session: Session): SessionPromptRegistry {
    const existing = this.prompts.get(session.id);
    if (isNotNil(existing)) return existing;
    const registry = new SessionPromptRegistry();
    this.prompts.set(session.id, registry);
    session.lifetimeController.signal.addEventListener(
      'abort',
      () => {
        registry.dropAllPendingAcknowledgments();
        this.prompts.delete(session.id);
      },
      { once: true }
    );
    return registry;
  }
}

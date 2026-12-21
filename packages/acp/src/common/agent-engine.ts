import type { AcpClient } from './acp-client';
import type { ElicitationCapability } from './types';
import {
  Agent,
  SessionManager,
  type Session,
  type AgentFactory,
} from '@eccentric-agent/core';
import { isNotNil } from '@vxti/typed';
import { log } from '../logger';
import { PromptRegistry } from './prompt-registry';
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
  agentFactory?: AgentFactory;
}

/** The version-neutral engine every protocol adapter runs on. Adapters
 *  register their version's handlers over it and translate the turns'
 *  neutral update stream through their `UpdateSink`. */
export class AgentEngine {
  public readonly sessions: SessionManager;
  /** Entries die with their session's lifetime controller (see
   *  `ensurePromptRegistry`). */
  public readonly prompts = new Map<string, PromptRegistry>();
  /** Child sessions announced on this connection, grouped by the parent that
   *  announced them. The handlers consult it because v2 answers every
   *  non-cancel request that names a child with `-32602` — also after the
   *  child's delegating turn has ended, which is why the registry outlives
   *  the turn. */
  public readonly childSessions = new ChildSessionRegistry();
  /** The adapter identity tells a second client (same adapter) from the
   *  router's version-switch candidate route (other adapter). */
  private activeConnection?: AcpConnection;
  /** Kept so a superseded connection's teardown can be detached before it
   *  fires. */
  private onConnectionAbort?: () => void;
  private _elicitationCapability?: ElicitationCapability;

  constructor(params: AgentEngineParams = {}) {
    this.sessions = new SessionManager(
      params.agentFactory ?? (props => new Agent(props))
    );
  }

  /** The client's elicitation capability advertised at `initialize`; unset
   *  means non-tool input requests are answered as cancelled. */
  public get elicitationCapability(): ElicitationCapability | undefined {
    return this._elicitationCapability;
  }

  /** Accepts a connection under the single-connection policy: an ACP agent
   *  is a subprocess of exactly one client, so a second live connection from
   *  the same adapter is refused, while one from the *other* adapter can
   *  only be the dual-stack router's repeat-initialize candidate route,
   *  which supersedes the live connection — refusing it would close the
   *  whole routed connection and break the client's version fallback. */
  public attachConnection(
    connection: EngineConnection,
    adapter: AcpClient
  ): void {
    const previous = this.activeConnection;
    if (isNotNil(previous) && !previous.connection.signal.aborted) {
      if (previous.adapter === adapter) {
        log('connection refused: this agent serves a single client connection');
        connection.close(
          new Error('ACP: this agent serves a single client connection')
        );
        return;
      }
      this.supersedeConnection(previous);
    }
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
  public ensurePromptRegistry(session: Session): PromptRegistry {
    const existing = this.prompts.get(session.sessionId);
    if (isNotNil(existing)) return existing;
    const registry = new PromptRegistry();
    this.prompts.set(session.sessionId, registry);
    session.lifetimeController.signal.addEventListener(
      'abort',
      () => {
        registry.dropAllHeld();
        this.prompts.delete(session.sessionId);
      },
      { once: true }
    );
    return registry;
  }
}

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

/** The connection surface the engine tracks, structurally satisfied by both
 *  protocol versions' `AgentConnection`. */
export interface EngineConnection {
  /** Aborts when the connection closes. */
  readonly signal: AbortSignal;
  /** Closes the connection; the single-connection refusal and the shutdown
   *  path both go through it. */
  close(error?: unknown): void;
}

/** The live connection together with the adapter that attached it. */
interface AcpConnection {
  connection: EngineConnection;
  adapter: AcpClient;
}

export interface AgentEngineParams {
  agentFactory?: AgentFactory;
}

/** The version-neutral engine every protocol adapter runs on: it owns the
 *  session registry, the per-session prompt registries, the child-session
 *  registry, the elicitation capability capture, the single-connection
 *  policy and the shutdown path. The adapters register their version's
 *  handlers over it and translate the turns' neutral update stream through
 *  their `UpdateSink` implementation. */
export class AgentEngine {
  public readonly sessions: SessionManager;
  /** Per-session prompt lifecycle bookkeeping; entries die with their
   *  session's lifetime controller (see `ensurePromptRegistry`). */
  public readonly prompts = new Map<string, PromptRegistry>();
  /** Ids of the child sessions announced on this connection, grouped by the
   *  parent that announced them. The turn's sub-agent forwarder registers
   *  each child it announces; the handlers consult this registry because v2
   *  answers every non-cancel request that names a child with `-32602` —
   *  also after the child's delegating turn has ended, which is why the
   *  registry outlives the turn. */
  public readonly childSessions = new ChildSessionRegistry();
  /** The live connection with the adapter that attached it; the adapter
   *  identity tells a second client (same adapter) from the router's
   *  version-switch candidate route (other adapter). */
  private activeConnection?: AcpConnection;
  /** The abort listener of the live connection; kept so a superseded
   *  connection's teardown can be detached before it fires. */
  private onConnectionAbort?: () => void;
  private _elicitationCapability?: ElicitationCapability;

  constructor(params: AgentEngineParams = {}) {
    this.sessions = new SessionManager(
      params.agentFactory ?? (props => new Agent(props))
    );
  }

  /** The client's elicitation capability advertised at `initialize`; nothing
   *  means non-tool input requests are answered as cancelled. */
  public get elicitationCapability(): ElicitationCapability | undefined {
    return this._elicitationCapability;
  }

  /** Accepts a connection under the single-connection policy: an ACP agent
   *  is a subprocess of exactly one client, so a second live connection from
   *  the same adapter is refused outright. From the *other* adapter it can
   *  only be the dual-stack router's repeat-initialize candidate route (each
   *  routed client connection opens at most one route per version), which
   *  supersedes the live connection — refusing it would close the whole
   *  routed connection and break the client's version fallback. Connection
   *  teardown tears the sessions down and clears the connection-scoped
   *  state. */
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
   *  survive a version switch (router contract), so they are torn down now,
   *  and the superseded connection's abort listener is detached so retiring
   *  it cannot wipe the incoming connection's captured state. The superseded
   *  connection is not closed here — the router retires its route after the
   *  candidate's initialize succeeds, and closing a not-yet-retired route's
   *  input would end the whole routed connection. Should the candidate still
   *  fail, the previous route stays active without its sessions — the
   *  adapters' initialize handlers do not reject, so this is unreachable
   *  today. */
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

  /** Records the client's elicitation capability, captured at `initialize`. */
  public captureElicitationCapability(
    capability: ElicitationCapability | undefined
  ): void {
    this._elicitationCapability = capability;
  }

  /** Closes the live connection, ending `serve()` on its `closed` promise.
   *  A no-op when no connection is live. */
  public close(): void {
    this.activeConnection?.connection.close();
  }

  /** The prompt registry of a session, created on first use. It lives as
   *  long as the session is live on the connection: on teardown, prompts
   *  received but never inserted are answered with `-32800`. */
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

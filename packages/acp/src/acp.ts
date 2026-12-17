import {
  PROTOCOL_VERSION,
  agent,
  type AgentApp,
  type AgentConnection,
  ClientApp,
  type Stream,
} from '@agentclientprotocol/sdk';
import { Agent, AgentMetadata, SessionManager } from '@eccentric-agent/core';
import { isNil, isNotNil } from '@vxti/typed';
import { log, logSession } from './logger';
import { runPrompt } from './prompt-turn';
import { type AcpAgentFactory } from './types';
import { PACKAGE_VERSION } from './version';

export interface AcpParams {
  agentFactory?: AcpAgentFactory;
}

export class ACP {
  private readonly app: AgentApp;
  private readonly factory: AcpAgentFactory;
  private readonly sessions: SessionManager;
  private connection?: AgentConnection;

  constructor(public readonly params: AcpParams = {}) {
    this.factory = params.agentFactory ?? (props => new Agent(props));
    this.sessions = new SessionManager(this.factory);
    this.app = agent({ name: AgentMetadata.NAME });
    this.registerHandlers();
  }

  connect(target: Stream | ClientApp): AgentConnection {
    // The branches are intentionally identical: `instanceof` narrowing only
    // lets each call match a distinct `AgentApp.connect` overload.
    return target instanceof ClientApp
      ? this.app.connect(target)
      : this.app.connect(target);
  }

  private registerHandlers(): void {
    this.app.onConnect(connection => {
      // An ACP agent is a subprocess of exactly one client: a second
      // connection while the first is still alive is refused outright.
      const previous = this.connection;
      if (isNotNil(previous) && !previous.signal.aborted) {
        log('connection refused: this agent serves a single client connection');
        connection.close(
          new Error('ACP: this agent serves a single client connection')
        );
        return;
      }
      this.connection = connection;
      connection.signal.addEventListener(
        'abort',
        () => {
          this.sessions.teardownAll();
          this.connection = undefined;
        },
        { once: true }
      );
    });

    this.app.onRequest('initialize', ctx => {
      // The client name is operational metadata; never log the full params.
      const clientName = isNil(ctx.params.clientInfo)
        ? undefined
        : ctx.params.clientInfo.name;
      log('initialize', 'client', clientName);
      return {
        protocolVersion: PROTOCOL_VERSION,
        agentInfo: {
          name: AgentMetadata.NAME,
          title: AgentMetadata.TITLE,
          version: PACKAGE_VERSION,
        },
        agentCapabilities: { promptCapabilities: {} },
        authMethods: [],
      };
    });

    this.app.onRequest('session/new', ctx => {
      const session = this.sessions.create({ cwd: ctx.params.cwd });
      logSession(
        session.sessionId,
        'session/new',
        'cwd',
        ctx.params.cwd,
        'sessionId',
        session.sessionId
      );
      return { sessionId: session.sessionId };
    });

    this.app.onRequest('session/prompt', ctx => runPrompt(this.sessions, ctx));

    this.app.onNotification('session/cancel', ctx => {
      logSession(
        ctx.params.sessionId,
        'session/cancel',
        'sessionId',
        ctx.params.sessionId
      );
      const session = this.sessions.get(ctx.params.sessionId);
      if (!session.hasValue()) return;
      // Every live turn is interrupted, queued ones included; a prompt sent
      // after the cancel ran is untouched and starts a fresh turn.
      session.value().interruptTurns();
    });
  }
}

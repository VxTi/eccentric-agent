import { TEST_CWD } from '@eccentric-agent/utils/__testutils__';
import { describe, expect, it, vi } from 'vitest';
import { Agent, type AgentInstanceFactory } from '../agent';
import { Logger } from '../logger';
import { type SessionId } from './common';
import { createSessionId, Session } from './session';
import { SessionManager } from './session-manager';

interface Deferred {
  promise: Promise<void>;
  resolve: () => void;
  reject: (error: unknown) => void;
}

function deferred(): Deferred {
  let resolve!: Deferred['resolve'];
  let reject!: Deferred['reject'];
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Stub factory keyed by the requested cwd, keeping the tests hermetic. */
function stubAgentFactory(): AgentInstanceFactory {
  return ({ sessionId, cwd, signal, lifetimeController }) => {
    const agent = { sessionId, cwd, signal } as unknown as Agent;
    // A real session so the turn-chain behaviours below keep exercising it.
    const session = new Session({
      sessionId,
      lifetimeController,
    });
    return { agent, session, logger: Logger.fromSession(session.id) };
  };
}

describe('SessionManager.create', () => {
  it('registers the created session under the agent sessionId it built', () => {
    const sessionId = createSessionId();
    const manager = new SessionManager(stubAgentFactory());

    const { agent, session } = manager.create({ sessionId, cwd: TEST_CWD });
    const lookup = manager.get(sessionId);

    expect.assert(lookup.hasValue());
    expect(lookup.value().agent).toBe(agent);
    expect(lookup.value().session).toBe(session);
  });

  it('passes the requested cwd and the session lifetime controller to the factory', () => {
    let captured: Parameters<AgentInstanceFactory>[0] | undefined;
    const manager = new SessionManager(props => {
      captured = props;
      return stubAgentFactory()(props);
    });

    const { session } = manager.create({ cwd: 'factory-props' });

    expect(captured).toEqual({
      cwd: 'factory-props',
      signal: session.lifetimeController.signal,
      lifetimeController: session.lifetimeController,
    });
  });

  it('keeps a distinct session per create', () => {
    const manager = new SessionManager(stubAgentFactory());

    const firstId = createSessionId();
    const secondId = createSessionId();

    const first = manager.create({ cwd: TEST_CWD, sessionId: firstId });
    const second = manager.create({ cwd: TEST_CWD, sessionId: secondId });

    expect(first).not.toBe(second);
    expect(manager.get(firstId).hasValue()).toBe(true);
    expect(manager.get(secondId).hasValue()).toBe(true);
  });

  it('builds a core Agent with the default factory', () => {
    const manager = new SessionManager();

    const instance = manager.create({ cwd: '/tmp/default-factory' });

    expect(instance.agent).toBeInstanceOf(Agent);
    expect(instance.session.lifetimeController.signal.aborted).toBe(false);
    expect(manager.get(instance.agent.sessionId).hasValue()).toBe(true);
  });

  it('rejects a factory that returns an already-registered sessionId', () => {
    const manager = new SessionManager(stubAgentFactory());
    const sessionId = createSessionId();
    const first = manager.create({ cwd: TEST_CWD, sessionId });

    expect(() => manager.create({ cwd: TEST_CWD, sessionId })).toThrow(
      'already registered'
    );
    expect(manager.get(sessionId).hasValue()).toBe(true);
    expect(first.session.lifetimeController.signal.aborted).toBe(false);
  });
});

describe('SessionManager.get', () => {
  const registeredSessionId = createSessionId();
  it.each`
    sessionId              | expected
    ${registeredSessionId} | ${true}
    ${'unknown'}           | ${false}
  `(
    'returns an Optional that hasValue $expected for $sessionId',
    ({ sessionId, expected }) => {
      const manager = new SessionManager(stubAgentFactory());
      manager.create({ cwd: TEST_CWD, sessionId });

      expect(manager.get(registeredSessionId).hasValue()).toBe(expected);
    }
  );
});

describe('Session.enqueueTurn', () => {
  it('starts the second turn only after the first resolves', async () => {
    const { session } = new SessionManager(stubAgentFactory()).create({
      cwd: 'serialized',
    });
    const first = deferred();
    const second = deferred();
    const order: string[] = [];
    const firstRun = session.enqueueTurn(async () => {
      order.push('first-start');
      await first.promise;
      order.push('first-end');
    });
    const secondRun = session.enqueueTurn(async () => {
      order.push('second-start');
      await second.promise;
      order.push('second-end');
    });

    await vi.waitFor(() => expect(order).toEqual(['first-start']));
    first.resolve();
    await vi.waitFor(() =>
      expect(order).toEqual(['first-start', 'first-end', 'second-start'])
    );
    second.resolve();

    await expect(firstRun).resolves.toBeUndefined();
    await expect(secondRun).resolves.toBeUndefined();
    expect(order).toEqual([
      'first-start',
      'first-end',
      'second-start',
      'second-end',
    ]);
  });

  it('runs a turn enqueued after a failed one', async () => {
    const { session } = new SessionManager(stubAgentFactory()).create({
      cwd: 'chain-survives',
    });

    const failing = session.enqueueTurn(() =>
      Promise.reject(new Error('turn failed'))
    );
    const succeeding = session.enqueueTurn(() =>
      Promise.resolve('after the failure')
    );

    await expect(failing).rejects.toThrow('turn failed');
    await expect(succeeding).resolves.toBe('after the failure');
  });
});

describe('Session.interruptTurns', () => {
  it('interrupts an in-flight and a queued turn without aborting the session controller', async () => {
    const { session } = new SessionManager(stubAgentFactory()).create({
      cwd: 'interrupted',
    });
    const inFlight = deferred();
    let inFlightTurn!: AbortController;
    let queuedTurn!: AbortController;
    const inFlightRun = session.enqueueTurn(async turn => {
      inFlightTurn = turn;
      await inFlight.promise;
    });
    const queuedRun = session.enqueueTurn(turn => {
      queuedTurn = turn;
      return Promise.resolve();
    });

    await vi.waitFor(() => expect(inFlightTurn).toBeDefined());
    session.interruptTurns();

    expect(inFlightTurn.signal.aborted).toBe(true);
    expect(session.lifetimeController.signal.aborted).toBe(false);

    inFlight.resolve();
    await inFlightRun;
    await queuedRun;

    // The queued turn observed the interrupt through its own controller.
    expect(queuedTurn.signal.aborted).toBe(true);

    let laterTurn!: AbortController;
    const laterRun = session.enqueueTurn(turn => {
      laterTurn = turn;
      return Promise.resolve();
    });
    await laterRun;

    expect(laterTurn.signal.aborted).toBe(false);
  });
});

describe('SessionManager.list', () => {
  it('lists the sessions the manager currently holds', () => {
    const manager = new SessionManager(stubAgentFactory());
    const first = manager.create({ cwd: 'first-session' });
    const second = manager.create({ cwd: 'second-session' });

    const listed = manager.list();

    expect(listed).toEqual([first, second]);
  });

  it('lists no sessions once they are torn down', () => {
    const manager = new SessionManager(stubAgentFactory());
    manager.create({ cwd: 'first-session' });

    manager.teardownAll();

    expect(manager.list()).toEqual([]);
  });
});

describe('SessionManager.teardown', () => {
  it('aborts the session lifetime controller and drops only that session', () => {
    const manager = new SessionManager(stubAgentFactory());
    const first = manager.create({ cwd: 'first-session' });
    const second = manager.create({ cwd: 'second-session' });

    manager.teardown(first.session.id);

    expect(first.session.lifetimeController.signal.aborted).toBe(true);
    expect(second.session.lifetimeController.signal.aborted).toBe(false);
    expect(manager.get(first.session.id).hasValue()).toBe(false);
    expect(manager.get(second.session.id).hasValue()).toBe(true);
  });

  it('leaves the registry unchanged for an unknown sessionId', () => {
    const manager = new SessionManager(stubAgentFactory());
    const only = manager.create({ cwd: 'only-session' });

    manager.teardown('unknown' as SessionId);

    expect(only.session.lifetimeController.signal.aborted).toBe(false);
    expect(manager.get(only.session.id).hasValue()).toBe(true);
  });
});

describe('Session.hasPendingTurns', () => {
  it('reports whether a turn is queued or running', async () => {
    const { session } = new SessionManager(stubAgentFactory()).create({
      cwd: 'pending-turns',
    });
    const gate = deferred();

    expect(session.hasPendingTurns).toBe(false);

    const run = session.enqueueTurn(async () => {
      await gate.promise;
    });
    await vi.waitFor(() => expect(session.hasPendingTurns).toBe(true));

    gate.resolve();
    await run;

    expect(session.hasPendingTurns).toBe(false);
  });
});

describe('SessionManager.teardownAll', () => {
  it('aborts every session lifetime controller and empties the registry', () => {
    const manager = new SessionManager(stubAgentFactory());
    const first = manager.create({ cwd: 'first-session' });
    const second = manager.create({ cwd: 'second-session' });

    manager.teardownAll();

    expect(first.session.lifetimeController.signal.aborted).toBe(true);
    expect(second.session.lifetimeController.signal.aborted).toBe(true);
    expect(manager.get('first-session' as SessionId).hasValue()).toBe(false);
    expect(manager.get('second-session' as SessionId).hasValue()).toBe(false);
  });
});

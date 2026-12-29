import { GlobalLogger } from '@eccentric-agent/core';
import { describe, expect, it, vi } from 'vitest';
import { AgentEngine, type EngineConnection } from './agent-engine';

const adapter = { connect: vi.fn(), close: vi.fn() };

describe('AgentEngine.attachConnection', () => {
  it('logs a failed abort teardown instead of leaking an unhandled rejection', async () => {
    const engine = new AgentEngine();
    vi.spyOn(engine.sessionManager, 'terminateAllSessions').mockRejectedValue(
      new Error('teardown failed')
    );
    const controller = new AbortController();
    const connection: EngineConnection = {
      signal: controller.signal,
      close: vi.fn(),
    };
    const globalLog = vi
      .spyOn(GlobalLogger, 'log')
      .mockImplementation(() => {});

    await engine.attachConnection(connection, adapter);
    controller.abort();

    await vi.waitFor(() =>
      expect(globalLog).toHaveBeenCalledWith(
        'failed to tear down sessions on connection abort',
        { error: expect.anything() }
      )
    );
  });
});

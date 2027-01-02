import { MessageType, mockFilePath } from '@eccentric-agent/utils';
import { describe, expect, it, vi } from 'vitest';
import { mockAgent, mockAgentInstance } from './__testutils__/agent-fixtures';

describe('AgentInstance.stop', () => {
  it('returns the in-flight stop promise to concurrent callers', async () => {
    const instance = mockAgentInstance(mockAgent());
    const gate = Promise.withResolvers<void>();
    vi.spyOn(instance.lspRegistry, 'close').mockReturnValue(gate.promise);
    vi.spyOn(instance.mcpRegistry, 'stop').mockResolvedValue(undefined);

    const first = instance.stop();
    const second = instance.stop();

    expect(second).toBe(first);

    gate.resolve();
    await expect(first).resolves.toBeUndefined();
    await expect(second).resolves.toBeUndefined();
  });

  it('awaits the actual teardown before resolving, not just the stopped flag', async () => {
    const instance = mockAgentInstance(mockAgent());
    const gate = Promise.withResolvers<void>();
    vi.spyOn(instance.lspRegistry, 'close').mockReturnValue(gate.promise);
    vi.spyOn(instance.mcpRegistry, 'stop').mockResolvedValue(undefined);

    const stopped = instance.stop();
    let settled = false;
    void stopped.then(() => {
      settled = true;
    });

    await vi.waitFor(() => expect(settled).toBe(false));

    gate.resolve();
    await stopped;

    expect(settled).toBe(true);
  });
});

describe('AgentInstance.loadMcpServers', () => {
  it('emits one generic failure notice listing every failed server', async () => {
    const instance = mockAgentInstance(mockAgent());
    vi.spyOn(instance.mcpRegistry, 'initialize').mockResolvedValue({
      failures: [
        {
          name: 'figma',
          reason: 'ECA_FIGMA_TOKEN is not set',
          sourcePath: mockFilePath('/home/dev/.agents/mcp.json'),
        },
        {
          name: 'docs',
          reason: 'command not found: docs-mcp',
          sourcePath: mockFilePath('session'),
        },
      ],
    });
    const emitMessage = vi.spyOn(instance.agent.eventEmitter, 'emitMessage');

    await instance.loadMcpServers();

    expect(emitMessage).toHaveBeenCalledWith({
      type: MessageType.GENERIC,
      failure: true,
      content:
        'Failed to initialize the following MCPs:\n' +
        '- figma: ECA_FIGMA_TOKEN is not set (/home/dev/.agents/mcp.json)\n' +
        '- docs: command not found: docs-mcp (session)',
    });
  });

  it('emits no failure notice when every server loaded', async () => {
    const instance = mockAgentInstance(mockAgent());
    vi.spyOn(instance.mcpRegistry, 'initialize').mockResolvedValue({
      failures: [],
    });
    const emitMessage = vi.spyOn(instance.agent.eventEmitter, 'emitMessage');

    await instance.loadMcpServers();

    expect(emitMessage).not.toHaveBeenCalled();
  });
});

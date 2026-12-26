import { describe, expect, it, vi, type Mock } from 'vitest';
import type { MCP } from './mcp';
import { McpRegistry } from './registry';

function mockServer(updates: Partial<{ name: string; close: Mock }> = {}): MCP {
  const { name = 'mock-server', close = vi.fn().mockResolvedValue(undefined) } =
    updates;
  return {
    params: { name },
    close,
  } as unknown as MCP;
}

describe('McpRegistry.close', () => {
  it('closes every registered server', async () => {
    const registry = new McpRegistry();
    const firstClose = vi.fn().mockResolvedValue(undefined);
    const secondClose = vi.fn().mockResolvedValue(undefined);
    registry.register(mockServer({ name: 'first', close: firstClose }));
    registry.register(mockServer({ name: 'second', close: secondClose }));

    await registry.close();

    expect(firstClose).toHaveBeenCalledOnce();
    expect(secondClose).toHaveBeenCalledOnce();
  });

  it('still closes the remaining servers when one fails to close', async () => {
    const registry = new McpRegistry();
    const brokenClose = vi.fn().mockRejectedValue(new Error('close failed'));
    const healthyClose = vi.fn().mockResolvedValue(undefined);
    registry.register(mockServer({ name: 'broken', close: brokenClose }));
    registry.register(mockServer({ name: 'healthy', close: healthyClose }));

    await expect(registry.close()).resolves.toBeUndefined();

    expect(healthyClose).toHaveBeenCalledOnce();
  });
});

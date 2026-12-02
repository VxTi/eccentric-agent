import { describe, expect, it, vi } from 'vitest';
import type { MCP } from './mcp';
import { McpRegistry } from './registry';

function fakeServer(
  name: string,
  close = vi.fn().mockResolvedValue(undefined)
): MCP {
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
    registry.register(fakeServer('first', firstClose));
    registry.register(fakeServer('second', secondClose));

    await registry.close();

    expect(firstClose).toHaveBeenCalledOnce();
    expect(secondClose).toHaveBeenCalledOnce();
  });

  it('still closes the remaining servers when one fails to close', async () => {
    const registry = new McpRegistry();
    const brokenClose = vi.fn().mockRejectedValue(new Error('close failed'));
    const healthyClose = vi.fn().mockResolvedValue(undefined);
    registry.register(fakeServer('broken', brokenClose));
    registry.register(fakeServer('healthy', healthyClose));

    await expect(registry.close()).resolves.toBeUndefined();

    expect(healthyClose).toHaveBeenCalledOnce();
  });

  it('resolves without closing anything when no server is registered', async () => {
    const registry = new McpRegistry();

    await expect(registry.close()).resolves.toBeUndefined();
  });
});

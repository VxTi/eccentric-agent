import { describe, expect, it } from 'vitest';
import { mcpConfigSchema, mcpServerConfigSchema } from './models';

describe('mcpConfigSchema', () => {
  it('parses the standard mcpServers key', () => {
    const parsed = mcpConfigSchema.parse({
      mcpServers: { weather: { command: 'uvx', args: ['weather-mcp'] } },
    });

    expect(parsed.mcpServers).toEqual({
      weather: { command: 'uvx', args: ['weather-mcp'] },
    });
  });

  it('normalizes the VS Code servers key to mcpServers', () => {
    const parsed = mcpConfigSchema.parse({
      servers: { weather: { url: 'https://example.com/mcp' } },
    });

    expect(parsed.mcpServers).toEqual({
      weather: { url: 'https://example.com/mcp' },
    });
  });

  it('rejects configs without a servers key', () => {
    expect(mcpConfigSchema.safeParse({}).success).toBe(false);
  });
});

describe('mcpServerConfigSchema', () => {
  it('parses a local server config', () => {
    const parsed = mcpServerConfigSchema.parse({
      command: 'uvx',
      args: ['my-mcp-server'],
      env: { API_KEY: 'secret' },
      disabled: false,
    });

    expect(parsed).toEqual({
      command: 'uvx',
      args: ['my-mcp-server'],
      env: { API_KEY: 'secret' },
      disabled: false,
    });
  });

  it('parses a remote server config with an explicit transport', () => {
    const parsed = mcpServerConfigSchema.parse({
      url: 'https://example.com/sse',
      transport: 'sse',
      headers: { 'X-Api-Key': 'key' },
    });

    expect(parsed).toEqual({
      url: 'https://example.com/sse',
      transport: 'sse',
      headers: { 'X-Api-Key': 'key' },
    });
  });

  it('parses a remote server config with an inferred transport', () => {
    const parsed = mcpServerConfigSchema.parse({
      url: 'https://weather.example.com/mcp',
    });

    expect(parsed).toEqual({
      url: 'https://weather.example.com/mcp',
      transport: 'http',
    });
  });

  it('rejects an unknown transport', () => {
    expect(
      mcpServerConfigSchema.safeParse({
        url: 'https://example.com/mcp',
        transport: 'websocket',
      }).success
    ).toBe(false);
  });

  it('rejects configs with neither command nor url', () => {
    expect(mcpServerConfigSchema.safeParse({ args: ['a'] }).success).toBe(
      false
    );
  });

  it('leaves env placeholders unresolved', () => {
    const parsed = mcpServerConfigSchema.parse({
      url: 'https://example.com/mcp',
      headers: { Authorization: 'Bearer $MY_SECRET' },
      oauth: { enabled: true, clientId: '$MY_ID' },
    });

    expect(parsed).toEqual({
      url: 'https://example.com/mcp',
      transport: 'http',
      headers: { Authorization: 'Bearer $MY_SECRET' },
      oauth: { enabled: true, clientId: '$MY_ID' },
    });
  });
});

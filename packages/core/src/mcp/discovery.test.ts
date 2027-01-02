import { type Fn, TEST_CWD } from '@eccentric-agent/utils';
import type { McpServerCommandConfig, McpServerUrlConfig } from './models';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  mockFs,
  resetMockFs,
} from '@eccentric-agent/utils/__testutils__/mock-fs';
import { EventName, eventOn, type AgentMessagePayload } from '../events';

const mcpFilePath = path.join(TEST_CWD, '.agents', 'mcp.json');
const userMcpFilePath = path.join(
  TEST_CWD,
  '/user-mcp-test',
  '.agents',
  'mcp.json'
);
const missingEnvVar = 'ECA_PROBE_MISSING_SECRET';
const presentEnvVar = 'ECA_PROBE_PRESENT_SECRET';

const mcpFilePathsRef: { current?: { user?: string; project?: string } } = {};

vi.mock('../config/discovery', () => ({
  getMcpFilePaths: (cwd: string) =>
    cwd === TEST_CWD ? (mcpFilePathsRef.current ?? {}) : {},
}));

// Config discovery never announces anything itself; the bus listener keeps
// that guarantee observable without mocking the messaging module.
const emitted: AgentMessagePayload[] = [];

import { discoverMcpConfigs, makeErrorMessage } from './discovery';

function writeMcpConfig(servers: Record<string, unknown>): void {
  mockFs.files.set(mcpFilePath, JSON.stringify({ mcpServers: servers }));
}

function writeUserMcpConfig(servers: Record<string, unknown>): void {
  mockFs.files.set(userMcpFilePath, JSON.stringify({ mcpServers: servers }));
}

let agentMessageCleanupFn: Fn;
beforeEach(() => {
  resetMockFs();
  vi.stubEnv(missingEnvVar, undefined);
  vi.stubEnv(presentEnvVar, undefined);
  emitted.length = 0;
  mcpFilePathsRef.current = { project: mcpFilePath };
  agentMessageCleanupFn = eventOn(EventName.AGENT_MESSAGE, event =>
    emitted.push(event.detail)
  );
});

afterEach(() => {
  agentMessageCleanupFn();
  vi.unstubAllEnvs();
});

describe('failureReason', () => {
  it('appends the root cause and connection hint of a nested fetch failure', () => {
    const cause = new Error('connect ECONNREFUSED 127.0.0.1:8080');
    const err = new TypeError('fetch failed', { cause });

    expect(makeErrorMessage(err)).toBe(
      'fetch failed: connect ECONNREFUSED 127.0.0.1:8080 (the server may not be running or the port may be wrong)'
    );
  });

  it('unwraps a multi-level cause chain without repeating messages', () => {
    const root = new Error('getaddrinfo ENOTFOUND api.example.com');
    const middle = new Error('request failed', { cause: root });
    const err = new TypeError('fetch failed', { cause: middle });

    expect(makeErrorMessage(err)).toBe(
      'fetch failed: request failed: getaddrinfo ENOTFOUND api.example.com (host not found — check the URL and DNS)'
    );
  });

  it('hints at TLS problems for certificate errors', () => {
    const cause = new Error('unable to verify the first certificate');
    const err = new TypeError('fetch failed', { cause });

    expect(makeErrorMessage(err)).toBe(
      'fetch failed: unable to verify the first certificate (TLS certificate could not be verified)'
    );
  });

  it('hints at PATH issues for missing stdio commands', () => {
    const err = new Error('spawn some-server ENOENT');

    expect(makeErrorMessage(err)).toBe(
      'spawn some-server ENOENT (command not found — check it is installed and on your PATH)'
    );
  });

  it('hints at authentication problems for 401 responses', () => {
    const err = new Error('HTTP 401 Unauthorized');

    expect(makeErrorMessage(err)).toBe(
      'HTTP 401 Unauthorized (authentication failed — check headers or OAuth configuration)'
    );
  });

  it('returns plain messages without a hint unchanged', () => {
    expect(
      makeErrorMessage(new Error('MCP server did not connect within 30s'))
    ).toBe('MCP server did not connect within 30s');
  });

  it('stringifies non-Error values', () => {
    expect(makeErrorMessage('boom')).toBe('boom');
  });
});

describe('discoverMcpConfigs', () => {
  it('merges user-level and project-level servers with project precedence', async () => {
    mcpFilePathsRef.current = { user: userMcpFilePath, project: mcpFilePath };
    writeUserMcpConfig({
      shared: { url: 'https://user.example.com/mcp' },
      userOnly: { url: 'https://user-only.example.com/mcp' },
    });
    writeMcpConfig({
      shared: { url: 'https://project.example.com/mcp' },
    });

    const { configs } = await discoverMcpConfigs(TEST_CWD);

    const byName = new Map(
      configs.map(config => [config.name, config.config as McpServerUrlConfig])
    );
    expect([...byName.keys()].sort()).toEqual(['shared', 'userOnly']);
    expect(byName.get('shared')?.url).toBe('https://project.example.com/mcp');
    expect(byName.get('userOnly')?.url).toBe(
      'https://user-only.example.com/mcp'
    );

    const sourceByServer = new Map(
      configs.map(config => [config.name, config.sourcePath])
    );
    expect(sourceByServer.get('shared')).toBe(mcpFilePath);
    expect(sourceByServer.get('userOnly')).toBe(userMcpFilePath);
  });

  it('skips env resolution for disabled servers', async () => {
    writeMcpConfig({
      jetbrains: {
        url: 'http://127.0.0.1:64542/stream',
        headers: { Authorization: `Bearer $${missingEnvVar}` },
        disabled: true,
      },
      weather: { url: 'https://weather.example.com/mcp' },
    });

    const { configs, failures } = await discoverMcpConfigs(TEST_CWD);

    expect(configs.map(config => config.name)).toEqual(['weather']);
    expect(failures).toEqual([]);
    expect(emitted).toHaveLength(0);
  });

  it('collects explicitly disabled servers separately from enabled ones', async () => {
    writeMcpConfig({
      weather: { url: 'https://weather.example.com/mcp' },
      jetbrains: {
        url: 'http://127.0.0.1:64542/stream',
        disabled: true,
      },
    });

    const { configs, failures, disabled } = await discoverMcpConfigs(TEST_CWD);

    expect(configs.map(config => config.name)).toEqual(['weather']);
    expect(failures).toEqual([]);
    expect(disabled).toEqual([{ name: 'jetbrains', sourcePath: mcpFilePath }]);
  });

  it('reports a failing server and still loads the remaining ones', async () => {
    writeMcpConfig({
      broken: {
        url: 'https://broken.example.com/mcp',
        headers: { Authorization: `Bearer $${missingEnvVar}` },
      },
      weather: { url: 'https://weather.example.com/mcp' },
    });

    const { configs, failures } = await discoverMcpConfigs(TEST_CWD);

    expect(configs.map(config => config.name)).toEqual(['weather']);
    expect(failures).toHaveLength(1);
    expect(failures[0]?.name).toBe('broken');
    expect(failures[0]?.sourcePath).toBe(mcpFilePath);
  });

  it('resolves env placeholders in stdio command, args and env', async () => {
    vi.stubEnv(presentEnvVar, 'probe-secret');
    writeMcpConfig({
      figma: {
        command: 'npx',
        args: [`--figma-api-key=$${presentEnvVar}`, '--stdio'],
        env: { FRAMELINK_PORT: `$${presentEnvVar}` },
      },
    });

    const {
      configs: [config],
    } = await discoverMcpConfigs(TEST_CWD);
    const commandConfig = config!.config as McpServerCommandConfig;

    expect(commandConfig.args).toEqual([
      '--figma-api-key=probe-secret',
      '--stdio',
    ]);
    expect(commandConfig.env).toEqual({ FRAMELINK_PORT: 'probe-secret' });
  });

  it('reports a stdio server with a missing env var and still loads the rest', async () => {
    writeMcpConfig({
      figma: { command: 'npx', args: [`--figma-api-key=$${missingEnvVar}`] },
      weather: { url: 'https://weather.example.com/mcp' },
    });

    const { configs, failures } = await discoverMcpConfigs(TEST_CWD);

    expect(configs.map(config => config.name)).toEqual(['weather']);
    expect(failures).toHaveLength(1);
    expect(failures[0]?.name).toBe('figma');
    expect(failures[0]?.reason).toContain('ECA_PROBE_MISSING_SECRET');
  });

  it('resolves env placeholders in headers and oauth credentials', async () => {
    vi.stubEnv(presentEnvVar, 'probe-secret');
    writeMcpConfig({
      weather: {
        url: 'https://weather.example.com/mcp',
        headers: { Authorization: `Bearer $${presentEnvVar}` },
        oauth: { enabled: true, clientId: `$${presentEnvVar}` },
      },
    });

    const {
      configs: [config],
    } = await discoverMcpConfigs(TEST_CWD);
    const urlConfig = config!.config as McpServerUrlConfig;

    expect(urlConfig.headers).toEqual({ Authorization: 'Bearer probe-secret' });
    expect(urlConfig.oauth).toEqual({
      enabled: true,
      clientId: 'probe-secret',
    });
  });
});

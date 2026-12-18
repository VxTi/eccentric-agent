import { ndJsonStream } from '@agentclientprotocol/sdk/experimental/v2';
import { fakeFs } from '@eccentric-agent/utils/__testutils__/fake-fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getApplicationLogFilePath } from '@eccentric-agent/core';
import {
  teardownApplicationLogFixture,
  useApplicationLogFixture,
} from './__testutils__';
import { serve } from './serve-agent';

vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const { fakeNodeFsModule } =
    await import('@eccentric-agent/utils/__testutils__/fake-fs');
  return fakeNodeFsModule(actual);
});

beforeEach(useApplicationLogFixture);
afterEach(teardownApplicationLogFixture);

function logOutput(): string {
  return fakeFs.files.get(getApplicationLogFilePath()) ?? '';
}

const ENCODER = new TextEncoder();
const DECODER = new TextDecoder();

const INITIALIZE = JSON.stringify({
  jsonrpc: '2.0',
  id: 0,
  method: 'initialize',
  params: {
    protocolVersion: 2,
    info: { name: 'smoke-client', version: '0.0.0' },
  },
});

const INITIALIZE_V1 = JSON.stringify({
  jsonrpc: '2.0',
  id: 0,
  method: 'initialize',
  params: {
    protocolVersion: 1,
    clientInfo: { name: 'legacy-client', version: '0.0.0' },
  },
});

const INITIALIZE_V1_DOWNGRADE = JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: 1,
    clientInfo: { name: 'legacy-client', version: '0.0.0' },
  },
});

const INITIALIZE_VERSION_ZERO = JSON.stringify({
  jsonrpc: '2.0',
  id: 0,
  method: 'initialize',
  params: { protocolVersion: 0 },
});

const SESSION_LIST = JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  method: 'session/list',
  params: {},
});

const SESSION_LIST_AFTER_DOWNGRADE = JSON.stringify({
  jsonrpc: '2.0',
  id: 2,
  method: 'session/list',
  params: {},
});

interface ServeFixture {
  send: (line: string) => void;
  close: () => void;
  responses: string[];
  done: Promise<void>;
}

function startServe(): ServeFixture {
  const responses: string[] = [];
  let send!: ReadableStreamDefaultController<Uint8Array>;
  const toAgent = new ReadableStream<Uint8Array>({
    start: controller => {
      send = controller;
    },
  });
  const fromAgent = new WritableStream<Uint8Array>({
    write: chunk => {
      responses.push(DECODER.decode(chunk));
    },
  });
  return {
    send: line => send.enqueue(ENCODER.encode(`${line}\n`)),
    close: () => send.close(),
    responses,
    done: serve(ndJsonStream(fromAgent, toAgent)),
  };
}

interface InitializeResponse {
  id: number;
  result?: {
    protocolVersion: number;
    info?: { name: string };
    agentInfo?: { name: string };
  };
  error?: {
    code: number;
    data?: { requested: number; supported: number[] };
  };
}

interface SessionListResponse {
  id: number;
  result?: { sessions: unknown[] };
}

describe('ACP stdio serve', () => {
  it('answers a v2 initialize over an ndjson stream and exits when the transport closes', async () => {
    const fixture = startServe();
    fixture.send(INITIALIZE);

    await vi.waitFor(() => expect(fixture.responses).toHaveLength(1));
    const response = JSON.parse(fixture.responses[0]!) as InitializeResponse;
    expect(response.id).toBe(0);
    expect(response.result?.protocolVersion).toBe(2);
    expect(response.result?.info?.name).toBe('eccentric-agent');

    fixture.close();
    await fixture.done;

    const output = logOutput();
    expect(output).toContain(' serving ACP over stdio');
    expect(output).toContain(' connection closed');
    expect(output).toContain(' initialize client=smoke-client');
    expect(output).toContain(' protocolVersion=2');
  });

  it('answers a v1 initialize offer with a v1 response and serves the session flows on the v1 route', async () => {
    const fixture = startServe();
    fixture.send(INITIALIZE_V1);

    await vi.waitFor(() => expect(fixture.responses).toHaveLength(1));
    const response = JSON.parse(fixture.responses[0]!) as InitializeResponse;
    expect(response.id).toBe(0);
    expect(response.result?.protocolVersion).toBe(1);
    expect(response.result?.agentInfo?.name).toBe('eccentric-agent');

    fixture.send(SESSION_LIST);
    await vi.waitFor(() => expect(fixture.responses).toHaveLength(2));
    const list = JSON.parse(fixture.responses[1]!) as SessionListResponse;
    expect(list.id).toBe(1);
    expect(list.result?.sessions).toEqual([]);

    fixture.close();
    await fixture.done;

    expect(logOutput()).toContain(' protocolVersion=1');
  });

  it('rejects an initialize below every configured version with -32022 and the supported versions', async () => {
    const fixture = startServe();
    fixture.send(INITIALIZE_VERSION_ZERO);

    await vi.waitFor(() => expect(fixture.responses).toHaveLength(1));
    const response = JSON.parse(fixture.responses[0]!) as InitializeResponse;
    expect(response.id).toBe(0);
    expect(response.error?.code).toBe(-32022);
    expect(response.error?.data).toEqual({
      requested: 0,
      supported: [1, 2],
    });

    fixture.close();
    await fixture.done;
  });

  it('survives a repeated initialize that downgrades to v1 and keeps serving the connection', async () => {
    const fixture = startServe();
    fixture.send(INITIALIZE);

    await vi.waitFor(() => expect(fixture.responses).toHaveLength(1));
    const v2Response = JSON.parse(fixture.responses[0]!) as InitializeResponse;
    expect(v2Response.result?.protocolVersion).toBe(2);

    fixture.send(INITIALIZE_V1_DOWNGRADE);
    await vi.waitFor(() => expect(fixture.responses).toHaveLength(2));
    const v1Response = JSON.parse(fixture.responses[1]!) as InitializeResponse;
    expect(v1Response.id).toBe(1);
    expect(v1Response.result?.protocolVersion).toBe(1);

    fixture.send(SESSION_LIST_AFTER_DOWNGRADE);
    await vi.waitFor(() => expect(fixture.responses).toHaveLength(3));
    const list = JSON.parse(fixture.responses[2]!) as SessionListResponse;
    expect(list.id).toBe(2);
    expect(list.result?.sessions).toEqual([]);

    fixture.close();
    await fixture.done;

    expect(logOutput()).toContain(' protocolVersion=2');
    expect(logOutput()).toContain(' protocolVersion=1');
  });
});

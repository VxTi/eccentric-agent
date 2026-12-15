import { ndJsonStream } from '@agentclientprotocol/sdk';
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
    protocolVersion: 1,
    clientInfo: { name: 'smoke-client', version: '0.0.0' },
  },
});

describe('ACP stdio serve', () => {
  it('answers initialize over an ndjson stream and exits when the transport closes', async () => {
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

    const done = serve(ndJsonStream(fromAgent, toAgent));
    send.enqueue(ENCODER.encode(`${INITIALIZE}\n`));

    await vi.waitFor(() => expect(responses).toHaveLength(1));
    const response = JSON.parse(responses[0]!) as {
      id: number;
      result: { protocolVersion: number; agentInfo?: { name: string } };
    };
    expect(response.id).toBe(0);
    expect(response.result.protocolVersion).toBe(1);
    expect(response.result.agentInfo?.name).toBe('eccentric-agent');

    send.close();
    await done;

    const output = logOutput();
    expect(output).toContain(' serving ACP over stdio');
    expect(output).toContain(' connection closed');
    expect(output).toContain(' initialize client=smoke-client');
  });
});

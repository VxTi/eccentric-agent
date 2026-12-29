import { type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { type Writable } from 'node:stream';
import { vi, type Mock } from 'vitest';

export type MockStdin = Writable & { write: Mock<(frame: Buffer) => void> };

export type MockChildProcess = ChildProcessWithoutNullStreams & {
  stdin: MockStdin;
  // The wider return type keeps the mock usable wherever the production
  // child process's `kill` result is ignored.
  kill: Mock<(signal?: NodeJS.Signals | number) => boolean | undefined>;
  // Writable in tests, unlike the readonly `exitCode` of ChildProcess.
  exitCode: number | null;
};

export function mockChildProcess(
  updates: Partial<MockChildProcess> = {}
): MockChildProcess {
  const stdin = Object.assign(new EventEmitter(), {
    write: vi.fn<(frame: Buffer) => void>(),
  });
  const child = Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    stdin,
    exitCode: null,
    signalCode: null,
    kill: vi.fn(),
  });
  // The EventEmitter surface is all consumers exercise; the rest of the
  // ChildProcess members are only present to satisfy the type.
  return Object.assign(child, updates) as unknown as MockChildProcess;
}

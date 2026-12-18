import os from 'node:os';
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import {
  fakeFs,
  resetFakeFs,
} from '@eccentric-agent/utils/__testutils__/fake-fs';

vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const { fakeNodeFsModule } =
    await import('@eccentric-agent/utils/__testutils__/fake-fs');
  return fakeNodeFsModule(actual);
});

import {
  getApplicationLogFilePath,
  getSessionLogFilePath,
} from '@eccentric-agent/core';
import { resetApplicationDirectoryCache } from '@eccentric-agent/core/src/app-dirs';
import { log, logSession } from './logger';

const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
const platformDescriptor = Object.getOwnPropertyDescriptor(
  process,
  'platform'
) as PropertyDescriptor;

beforeEach(() => {
  resetFakeFs();
  resetApplicationDirectoryCache();
  vi.spyOn(os, 'homedir').mockReturnValue('/home/tester');
  Object.defineProperty(process, 'platform', {
    configurable: true,
    enumerable: true,
    value: 'darwin',
  });
  stderr.mockImplementation(() => true);
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2025-06-01T12:34:56.789Z'));
});

afterEach(() => {
  vi.useRealTimers();
  Object.defineProperty(process, 'platform', platformDescriptor);
  stderr.mockClear();
});

afterAll(() => {
  stderr.mockRestore();
});

function logFileContent(): string {
  return fakeFs.files.get(getApplicationLogFilePath()) ?? '';
}

describe('log', () => {
  it('appends a single ISO-timestamped line to the application log file', () => {
    log('initialize');

    expect(logFileContent()).toBe('2025-06-01T12:34:56.789Z initialize\n');
  });

  it.each`
    fields                              | rendered
    ${[]}                               | ${'event'}
    ${['cwd', '/tmp/proj']}             | ${'event cwd=/tmp/proj'}
    ${['a', 1, 'b', true, 'c', null]}   | ${'event a=1 b=true c=null'}
    ${['ids', ['x', 'y']]}              | ${'event ids=["x","y"]'}
    ${['update', { type: 'chunk' }]}    | ${'event update={"type":"chunk"}'}
    ${['gone', undefined, 'kept', 'v']} | ${'event kept=v'}
  `(
    'appends "<timestamp> $rendered" for fields $fields',
    ({ fields, rendered }) => {
      log('event', ...fields);

      expect(logFileContent()).toBe(`2025-06-01T12:34:56.789Z ${rendered}\n`);
    }
  );

  it('appends across calls without truncating earlier lines', () => {
    log('first');
    log('second');

    expect(logFileContent()).toBe(
      '2025-06-01T12:34:56.789Z first\n2025-06-01T12:34:56.789Z second\n'
    );
  });

  it('falls back to stderr when the log file cannot be written', () => {
    fakeFs.appendFileSync.mockImplementation(() => {
      throw new Error('EACCES');
    });

    log('event', 'a', 1);

    expect(stderr).toHaveBeenCalledExactlyOnceWith(
      '2025-06-01T12:34:56.789Z event a=1\n'
    );
  });

  it('does not throw when both channels fail', () => {
    fakeFs.appendFileSync.mockImplementation(() => {
      throw new Error('EACCES');
    });
    stderr.mockImplementation(() => {
      throw new Error('EPIPE');
    });

    expect(() => log('event', 'a', 1)).not.toThrow();
  });

  it('does not throw on a non-serializable field value', () => {
    expect(() => log('event', 'n', 1n)).not.toThrow();
  });
});

describe('logSession', () => {
  it('appends to the log file under sessions/<sessionId>', () => {
    logSession('session-1', 'session/prompt', 'blocks', 1);

    expect(fakeFs.files.get(getSessionLogFilePath('session-1'))).toBe(
      '2025-06-01T12:34:56.789Z session/prompt blocks=1\n'
    );
  });

  it('does not write to the application log file', () => {
    logSession('session-1', 'session/prompt');

    expect(logFileContent()).toBe('');
  });

  it('falls back to stderr when the session log file cannot be written', () => {
    fakeFs.appendFileSync.mockImplementation(() => {
      throw new Error('EACCES');
    });

    logSession('session-1', 'event', 'a', 1);

    expect(stderr).toHaveBeenCalledExactlyOnceWith(
      '2025-06-01T12:34:56.789Z event a=1\n'
    );
  });

  it('does not throw when both channels fail', () => {
    fakeFs.appendFileSync.mockImplementation(() => {
      throw new Error('EACCES');
    });
    stderr.mockImplementation(() => {
      throw new Error('EPIPE');
    });

    expect(() => logSession('session-1', 'event')).not.toThrow();
  });
});

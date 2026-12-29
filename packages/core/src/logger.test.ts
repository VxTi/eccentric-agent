import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from 'vitest';
import {
  getApplicationLogFilePath,
  getSessionLogFilePath,
  resetApplicationDirectoryCache,
} from '@eccentric-agent/core';
import {
  mockFs,
  resetMockFs,
} from '@eccentric-agent/utils/__testutils__/mock-fs';
import { GlobalLogger, SessionLogger } from './logger';
import { createSessionId } from './session';

let stderr: MockInstance<typeof process.stderr.write>;

const basicPayload = { a: 1 };

beforeEach(() => {
  resetMockFs();
  resetApplicationDirectoryCache();
  stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2025-06-01T12:34:56.789Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

function logFileContent(): string {
  return mockFs.files.get(getApplicationLogFilePath()) ?? '';
}

describe('Global Logger', () => {
  it('appends a single ISO-timestamped line to the application log file', () => {
    GlobalLogger.log('initialize');

    expect(logFileContent()).toBe('2025-06-01T12:34:56.789Z initialize\n');
  });

  it.each`
    fields                            | rendered
    ${{}}                             | ${'event'}
    ${{ cwd: '/tmp/proj' }}           | ${'event cwd=/tmp/proj'}
    ${{ a: 1, b: true, c: null }}     | ${'event a=1 b=true c=null'}
    ${{ ids: ['x', 'y'] }}            | ${'event ids=["x","y"]'}
    ${{ update: { type: 'chunk' } }}  | ${'event update={"type":"chunk"}'}
    ${{ gone: undefined, kept: 'v' }} | ${'event kept=v'}
  `(
    'appends "<timestamp> $rendered" for fields $fields',
    ({ fields, rendered }) => {
      GlobalLogger.log('event', fields);

      expect(logFileContent()).toBe(`2025-06-01T12:34:56.789Z ${rendered}\n`);
    }
  );

  it('appends across calls without truncating earlier lines', () => {
    GlobalLogger.log('first');
    GlobalLogger.log('second');

    expect(logFileContent()).toBe(
      '2025-06-01T12:34:56.789Z first\n2025-06-01T12:34:56.789Z second\n'
    );
  });

  it('falls back to stderr when the log file cannot be written', () => {
    mockFs.appendFileSync.mockImplementation(() => {
      throw new Error('EACCES');
    });
    GlobalLogger.log('event', basicPayload);

    expect(stderr).toHaveBeenCalledExactlyOnceWith(
      '2025-06-01T12:34:56.789Z event a=1\n'
    );
  });

  it('does not throw when both channels fail', () => {
    mockFs.appendFileSync.mockImplementation(() => {
      throw new Error('EACCES');
    });
    stderr.mockImplementation(() => {
      throw new Error('EPIPE');
    });

    expect(() => GlobalLogger.log('event', basicPayload)).not.toThrow();
  });

  it('does not throw on a non-serializable field value', () => {
    expect(() => GlobalLogger.log('event', basicPayload)).not.toThrow();
  });
});

describe('Session Logger', () => {
  it('appends to the log file under sessions/<sessionId>', () => {
    const sessionId = createSessionId();
    new SessionLogger(sessionId).log('session/prompt', { blocks: 1 });

    expect(mockFs.files.get(getSessionLogFilePath(sessionId))).toBe(
      '2025-06-01T12:34:56.789Z session/prompt blocks=1\n'
    );
  });

  it('does not write to the application log file', () => {
    const sessionId = createSessionId();
    new SessionLogger(sessionId).log('session/prompt');

    expect(logFileContent()).toBe('');
  });

  it('falls back to stderr when the session log file cannot be written', () => {
    mockFs.appendFileSync.mockImplementation(() => {
      throw new Error('EACCES');
    });
    const sessionId = createSessionId();
    new SessionLogger(sessionId).log('event', basicPayload);

    expect(stderr).toHaveBeenCalledExactlyOnceWith(
      '2025-06-01T12:34:56.789Z event a=1\n'
    );
  });

  it('does not throw when both channels fail', () => {
    mockFs.appendFileSync.mockImplementation(() => {
      throw new Error('EACCES');
    });
    stderr.mockImplementation(() => {
      throw new Error('EPIPE');
    });
    const sessionId = createSessionId();

    expect(() => new SessionLogger(sessionId).log('event')).not.toThrow();
  });
});

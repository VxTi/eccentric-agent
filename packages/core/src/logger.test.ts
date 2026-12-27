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
import { createGlobalLogger, createSessionLogger } from './logger';
import type { SessionId } from './session/session';

let stderr: MockInstance<typeof process.stderr.write>;

beforeEach(() => {
  // The stderr-fallback tests poison `appendFileSync` with a throwing mock;
  // the reset restores the default implementations between tests.
  resetMockFs();
  // The reset also clears the mock directories, so the cached application
  // directory must be re-created on next use.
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

describe('createGlobalLogger', () => {
  it('appends a single ISO-timestamped line to the application log file', () => {
    const logger = createGlobalLogger();
    logger.log('initialize');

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
      const logger = createGlobalLogger();
      logger.log('event', ...fields);

      expect(logFileContent()).toBe(`2025-06-01T12:34:56.789Z ${rendered}\n`);
    }
  );

  it('appends across calls without truncating earlier lines', () => {
    const logger = createGlobalLogger();
    logger.log('first');
    logger.log('second');

    expect(logFileContent()).toBe(
      '2025-06-01T12:34:56.789Z first\n2025-06-01T12:34:56.789Z second\n'
    );
  });

  it('falls back to stderr when the log file cannot be written', () => {
    mockFs.appendFileSync.mockImplementation(() => {
      throw new Error('EACCES');
    });
    const logger = createGlobalLogger();

    logger.log('event', 'a', 1);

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
    const logger = createGlobalLogger();

    expect(() => logger.log('event', 'a', 1)).not.toThrow();
  });

  it('does not throw on a non-serializable field value', () => {
    const logger = createGlobalLogger();

    expect(() => logger.log('event', 'n', 1n)).not.toThrow();
  });
});

describe('createSessionLogger', () => {
  it('appends to the log file under sessions/<sessionId>', () => {
    const logger = createSessionLogger('session-1' as SessionId);
    logger.log('session/prompt', 'blocks', 1);

    expect(
      mockFs.files.get(getSessionLogFilePath('session-1' as SessionId))
    ).toBe('2025-06-01T12:34:56.789Z session/prompt blocks=1\n');
  });

  it('does not write to the application log file', () => {
    const logger = createSessionLogger('session-1' as SessionId);
    logger.log('session/prompt');

    expect(logFileContent()).toBe('');
  });

  it('falls back to stderr when the session log file cannot be written', () => {
    mockFs.appendFileSync.mockImplementation(() => {
      throw new Error('EACCES');
    });
    const logger = createSessionLogger('session-1' as SessionId);

    logger.log('event', 'a', 1);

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
    const logger = createSessionLogger('session-1' as SessionId);

    expect(() => logger.log('event')).not.toThrow();
  });
});

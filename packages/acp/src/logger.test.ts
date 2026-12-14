import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { log } from './logger';

const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);

beforeEach(() => {
  stderr.mockImplementation(() => true);
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2025-06-01T12:34:56.789Z'));
});

afterEach(() => {
  vi.useRealTimers();
  stderr.mockClear();
});

afterAll(() => {
  stderr.mockRestore();
});

describe('log', () => {
  it('writes a single ISO-timestamped line to stderr', () => {
    log('initialize');

    expect(stderr).toHaveBeenCalledExactlyOnceWith(
      '2025-06-01T12:34:56.789Z initialize\n'
    );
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
    'writes "<timestamp> $rendered" for fields $fields',
    ({ fields, rendered }) => {
      log('event', ...fields);

      expect(stderr).toHaveBeenCalledExactlyOnceWith(
        `2025-06-01T12:34:56.789Z ${rendered}\n`
      );
    }
  );

  it('does not throw when the write fails', () => {
    stderr.mockImplementation(() => {
      throw new Error('EPIPE');
    });

    expect(() => log('event', 'a', 1)).not.toThrow();
  });

  it('does not throw on a non-serializable field value', () => {
    expect(() => log('event', 'n', 1n)).not.toThrow();
  });
});

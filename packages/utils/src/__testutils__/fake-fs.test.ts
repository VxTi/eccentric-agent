import { beforeEach, describe, expect, it } from 'vitest';
import { fakeFs, resetFakeFs } from './fake-fs';

beforeEach(() => {
  resetFakeFs();
});

describe('fakeFs.mkdirSync', () => {
  it('creates a nested directory non-recursively when its parent exists', () => {
    fakeFs.directories.add('/a');

    fakeFs.mkdirSync('/a/b');

    expect(fakeFs.directories.has('/a/b')).toBe(true);
  });

  it('throws ENOENT when the parent directory does not exist', () => {
    expect(() => fakeFs.mkdirSync('/missing/child')).toThrowError(
      expect.objectContaining({ code: 'ENOENT' })
    );
    expect(fakeFs.directories.has('/missing/child')).toBe(false);
  });

  it('throws ENOENT when an intermediate segment is missing', () => {
    fakeFs.directories.add('/a');

    expect(() => fakeFs.mkdirSync('/a/b/c')).toThrowError(
      expect.objectContaining({ code: 'ENOENT' })
    );
    expect(fakeFs.directories.has('/a/b/c')).toBe(false);
  });

  it('creates every segment in one call in recursive mode', () => {
    fakeFs.mkdirSync('/a/b/c', { recursive: true });

    expect(fakeFs.directories.has('/a')).toBe(true);
    expect(fakeFs.directories.has('/a/b')).toBe(true);
    expect(fakeFs.directories.has('/a/b/c')).toBe(true);
  });
});

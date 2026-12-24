import { beforeEach, describe, expect, it } from 'vitest';
import { mockFs, resetMockFs } from './mock-fs';

beforeEach(() => {
  resetMockFs();
});

describe('mockFs.mkdirSync', () => {
  it('creates a nested directory non-recursively when its parent exists', () => {
    mockFs.directories.add('/a');

    mockFs.mkdirSync('/a/b');

    expect(mockFs.directories.has('/a/b')).toBe(true);
  });

  it('throws ENOENT when the parent directory does not exist', () => {
    expect(() => mockFs.mkdirSync('/missing/child')).toThrowError(
      expect.objectContaining({ code: 'ENOENT' })
    );
    expect(mockFs.directories.has('/missing/child')).toBe(false);
  });

  it('throws ENOENT when an intermediate segment is missing', () => {
    mockFs.directories.add('/a');

    expect(() => mockFs.mkdirSync('/a/b/c')).toThrowError(
      expect.objectContaining({ code: 'ENOENT' })
    );
    expect(mockFs.directories.has('/a/b/c')).toBe(false);
  });

  it('creates every segment in one call in recursive mode', () => {
    mockFs.mkdirSync('/a/b/c', { recursive: true });

    expect(mockFs.directories.has('/a')).toBe(true);
    expect(mockFs.directories.has('/a/b')).toBe(true);
    expect(mockFs.directories.has('/a/b/c')).toBe(true);
  });
});

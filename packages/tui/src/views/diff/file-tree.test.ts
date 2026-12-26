import { describe, expect, it } from 'vitest';
import { makeFileTreeRows } from './file-tree';

describe('buildTreeRows', () => {
  it('returns one file row per root-level file', () => {
    const rows = makeFileTreeRows([{ filePath: 'a.ts' }, { filePath: 'b.ts' }]);

    expect(rows).toEqual([
      {
        kind: 'file',
        filePath: 'a.ts',
        label: 'a.ts',
        prefix: '├ ',
        fileIndex: 0,
      },
      {
        kind: 'file',
        filePath: 'b.ts',
        label: 'b.ts',
        prefix: '└ ',
        fileIndex: 1,
      },
    ]);
  });

  it('returns a single root file with a closing corner', () => {
    const rows = makeFileTreeRows([{ filePath: 'only.ts' }]);

    expect(rows).toEqual([
      {
        kind: 'file',
        filePath: 'only.ts',
        label: 'only.ts',
        prefix: '└ ',
        fileIndex: 0,
      },
    ]);
  });

  it('groups nested files under directory rows', () => {
    const rows = makeFileTreeRows([
      { filePath: 'src/index.ts' },
      { filePath: 'src/app/main.tsx' },
    ]);

    expect(rows).toEqual([
      { kind: 'directory', filePath: 'src', label: 'src', prefix: '└ ' },
      {
        kind: 'file',
        filePath: 'src/index.ts',
        label: 'index.ts',
        prefix: '  ├ ',
        fileIndex: 0,
      },
      { kind: 'directory', filePath: 'src/app', label: 'app', prefix: '  └ ' },
      {
        kind: 'file',
        filePath: 'src/app/main.tsx',
        label: 'main.tsx',
        prefix: '    └ ',
        fileIndex: 1,
      },
    ]);
  });

  it('draws a vertical connector while a branch continues', () => {
    const rows = makeFileTreeRows([
      { filePath: 'src/a.ts' },
      { filePath: 'src/nested/x.ts' },
      { filePath: 'src/z.ts' },
    ]);

    expect(rows.map(row => `${row.prefix}${row.label}`)).toEqual([
      '└ src',
      '  ├ a.ts',
      '  ├ nested',
      '  │ └ x.ts',
      '  └ z.ts',
    ]);
  });

  it('emits a shared directory row only once', () => {
    const rows = makeFileTreeRows([
      { filePath: 'src/one.ts' },
      { filePath: 'src/two.ts' },
    ]);

    expect(rows.filter(row => row.kind === 'directory')).toEqual([
      { kind: 'directory', filePath: 'src', label: 'src', prefix: '└ ' },
    ]);
  });

  it('mixes root files and grouped directories without reordering', () => {
    const rows = makeFileTreeRows([
      { filePath: 'root.ts' },
      { filePath: 'lib/inner.ts' },
      { filePath: 'other.ts' },
    ]);

    expect(rows.map(row => `${row.prefix}${row.label}`)).toEqual([
      '├ root.ts',
      '├ lib',
      '│ └ inner.ts',
      '└ other.ts',
    ]);
  });

  it('keeps file rows pointing at their original list index', () => {
    const rows = makeFileTreeRows([
      { filePath: 'z/deep/file.ts' },
      { filePath: 'a.ts' },
    ]);

    const fileRows = rows.filter(row => row.kind === 'file');
    expect(fileRows.map(row => row.fileIndex)).toEqual([0, 1]);
  });
});

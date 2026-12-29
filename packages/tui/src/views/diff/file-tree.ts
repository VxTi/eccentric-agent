import { isNonEmptyArray, isNotNil } from '@vxti/typed';

const LAST_CONNECTOR = '└ ';
const SIBLING_CONNECTOR = '├ ';
const LAST_INDENT = '  ';
const CONTINUED_INDENT = '│ ';

interface ITreeRowBase {
  filePath: string;
  label: string;
  prefix: string;
}

interface DirectoryTreeRow extends ITreeRowBase {
  kind: 'directory';
}

interface FileTreeRow extends ITreeRowBase {
  kind: 'file';
  fileIndex: number;
}

export type TreeRow = DirectoryTreeRow | FileTreeRow;

interface TreeNode {
  name: string;
  filePath: string;
  children: TreeNode[];
  fileIndex?: number;
}

export function makeFileTreeRows(files: { filePath: string }[]): TreeRow[] {
  const root = buildNodeTree(files);
  const rows: TreeRow[] = [];

  const walk = (node: TreeNode, descendantsPrefix: string): void => {
    node.children.forEach((child, index) => {
      const isLast = index === node.children.length - 1;
      const prefix =
        descendantsPrefix + (isLast ? LAST_CONNECTOR : SIBLING_CONNECTOR);

      const { filePath } = child;

      if (isNotNil(child.fileIndex)) {
        rows.push({
          kind: 'file',
          filePath,
          label: child.name,
          prefix,
          fileIndex: child.fileIndex,
        });

        // A changed path can also be an ancestor of another changed path
        // (e.g. `src` and `src/x.ts`); the file row stands in for the
        // directory row, so its children must still be rendered or they
        // would vanish from the sidebar.
        if (isNonEmptyArray(child.children)) {
          walk(
            child,
            descendantsPrefix + (isLast ? LAST_INDENT : CONTINUED_INDENT)
          );
        }
        return;
      }

      rows.push({
        kind: 'directory',
        filePath,
        label: child.name,
        prefix,
      });

      walk(
        child,
        descendantsPrefix + (isLast ? LAST_INDENT : CONTINUED_INDENT)
      );
    });
  };

  walk(root, '');

  return rows;
}

function buildNodeTree(files: { filePath: string }[]): TreeNode {
  const root: TreeNode = { name: '', filePath: '', children: [] };

  files.forEach((file, fileIndex) => {
    const segments = file.filePath.split('/');
    let node = root;

    segments.forEach((segment, depth) => {
      const filePath = segments.slice(0, depth + 1).join('/');
      let child = node.children.find(candidate => candidate.name === segment);

      if (!child) {
        child = { name: segment, filePath, children: [] };
        node.children.push(child);
      }

      if (depth === segments.length - 1) {
        child.fileIndex = fileIndex;
      }

      node = child;
    });
  });

  return root;
}

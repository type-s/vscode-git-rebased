export interface ChangeTreeFile<T> {
  kind: 'file';
  file: T;
}

export interface ChangeTreeFolder<T> {
  kind: 'folder';
  name: string;
  path: string;
  children: ChangeTreeNode<T>[];
}

export type ChangeTreeNode<T> = ChangeTreeFolder<T> | ChangeTreeFile<T>;

interface MutableFolder<T extends { path: string }> {
  name: string;
  path: string;
  folders: Map<string, MutableFolder<T>>;
  files: T[];
}

function compareNames(a: string, b: string): number {
  const lowerA = a.toLowerCase();
  const lowerB = b.toLowerCase();
  if (lowerA !== lowerB) {
    return lowerA < lowerB ? -1 : 1;
  }
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
}

function pathFileName(path: string): string {
  const index = path.lastIndexOf('/');
  return index >= 0 ? path.slice(index + 1) : path;
}

function toNodes<T extends { path: string }>(folder: MutableFolder<T>): ChangeTreeNode<T>[] {
  const folders = [...folder.folders.values()]
    .sort((a, b) => compareNames(a.name, b.name))
    .map<ChangeTreeNode<T>>((child) => ({
      kind: 'folder',
      name: child.name,
      path: child.path,
      children: toNodes(child),
    }));
  const files = [...folder.files]
    .sort((a, b) => compareNames(pathFileName(a.path), pathFileName(b.path)) || compareNames(a.path, b.path))
    .map<ChangeTreeNode<T>>((file) => ({ kind: 'file', file }));
  return [...folders, ...files];
}

/**
 * Build a nested file tree from Git paths (`src/utils/format.ts`). Folders sort
 * before files at each level, both case-insensitively by name.
 */
export function buildChangeTree<T extends { path: string }>(
  files: readonly T[],
): ChangeTreeNode<T>[] {
  const root: MutableFolder<T> = { name: '', path: '', folders: new Map(), files: [] };
  for (const file of files) {
    const segments = file.path.split('/').filter((segment) => segment.length > 0);
    const fileName = segments.pop();
    if (!fileName) {
      continue;
    }
    let folder = root;
    let accumulated = '';
    for (const segment of segments) {
      accumulated = accumulated ? `${accumulated}/${segment}` : segment;
      let child = folder.folders.get(segment);
      if (!child) {
        child = { name: segment, path: accumulated, folders: new Map(), files: [] };
        folder.folders.set(segment, child);
      }
      folder = child;
    }
    folder.files.push(file);
  }
  return toNodes(root);
}

/** Return every file contained in a tree node (the file itself for leaf nodes). */
export function collectTreeFiles<T>(node: ChangeTreeNode<T>): T[] {
  if (node.kind === 'file') {
    return [node.file];
  }
  const out: T[] = [];
  for (const child of node.children) {
    out.push(...collectTreeFiles(child));
  }
  return out;
}

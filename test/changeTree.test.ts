import { describe, expect, it } from 'vitest';
import {
  buildChangeTree,
  collectTreeFiles,
  type ChangeTreeFolder,
  type ChangeTreeNode,
} from '../src/core/changeTree';

interface FileLike {
  path: string;
}

function file(path: string): FileLike {
  return { path };
}

type Summary = string | { folder: string; path: string; children: Summary[] };

function summarize<T extends { path: string }>(nodes: ChangeTreeNode<T>[]): Summary[] {
  return nodes.map((node): Summary =>
    node.kind === 'folder'
      ? { folder: node.name, path: node.path, children: summarize(node.children) }
      : node.file.path,
  );
}

describe('change tree', () => {
  it('nests files by directory and sorts folders before files', () => {
    const files = [
      file('src/utils/format.ts'),
      file('test/app.test.ts'),
      file('src/app.ts'),
      file('legacy/old-config.ts'),
      file('src/ui/new-name.ts'),
      file('README.md'),
    ];
    expect(summarize(buildChangeTree(files))).toEqual([
      {
        folder: 'legacy',
        path: 'legacy',
        children: ['legacy/old-config.ts'],
      },
      {
        folder: 'src',
        path: 'src',
        children: [
          {
            folder: 'ui',
            path: 'src/ui',
            children: ['src/ui/new-name.ts'],
          },
          {
            folder: 'utils',
            path: 'src/utils',
            children: ['src/utils/format.ts'],
          },
          'src/app.ts',
        ],
      },
      {
        folder: 'test',
        path: 'test',
        children: ['test/app.test.ts'],
      },
      'README.md',
    ]);
  });

  it('keeps single-child directories nested and sorts case-insensitively', () => {
    const files = [
      file('b/Zeta.ts'),
      file('b/alpha.ts'),
      file('A/one.ts'),
      file('a/two.ts'),
    ];
    expect(summarize(buildChangeTree(files))).toEqual([
      {
        folder: 'A',
        path: 'A',
        children: ['A/one.ts'],
      },
      {
        folder: 'a',
        path: 'a',
        children: ['a/two.ts'],
      },
      {
        folder: 'b',
        path: 'b',
        children: ['b/alpha.ts', 'b/Zeta.ts'],
      },
    ]);
  });

  it('collects every file under a folder node', () => {
    const files = [
      file('src/app.ts'),
      file('src/utils/format.ts'),
      file('src/ui/new-name.ts'),
      file('notes/todo.md'),
    ];
    const tree = buildChangeTree(files);
    const src = tree.find((node) => node.kind === 'folder' && node.name === 'src') as
      | ChangeTreeFolder<FileLike>
      | undefined;
    expect(src).toBeDefined();
    expect(collectTreeFiles(src!).map((item) => item.path)).toEqual([
      'src/ui/new-name.ts',
      'src/utils/format.ts',
      'src/app.ts',
    ]);
    const ui = src!.children.find(
      (node): node is ChangeTreeFolder<FileLike> => node.kind === 'folder' && node.name === 'ui',
    )!;
    expect(collectTreeFiles(ui.children[0]).map((item) => item.path)).toEqual([
      'src/ui/new-name.ts',
    ]);
  });

  it('handles empty input, leading slashes and malformed paths', () => {
    expect(buildChangeTree([])).toEqual([]);
    expect(
      summarize(buildChangeTree([file('/root/file.ts'), file(''), file('/')])),
    ).toEqual([
      {
        folder: 'root',
        path: 'root',
        children: ['/root/file.ts'],
      },
    ]);
  });
});

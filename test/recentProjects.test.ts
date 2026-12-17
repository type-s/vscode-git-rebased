import { describe, expect, it } from 'vitest';
import {
  addRecentProject,
  normalizeRecentProjects,
  RECENT_PROJECTS_LIMIT,
  removeRecentProject,
  type RecentProject,
} from '../src/core/recentProjects';

function project(uri: string, lastOpened: number, name = uri): RecentProject {
  return { uri, name, kind: 'folder', lastOpened };
}

describe('recent projects list', () => {
  it('normalizes stored data, drops invalid entries and de-duplicates by uri', () => {
    const list = normalizeRecentProjects({
      projects: [
        { uri: 'file:///a', name: 'a', kind: 'folder', lastOpened: 10 },
        { uri: 'file:///b', name: 'b', kind: 'workspace', lastOpened: 20 },
        { uri: 'file:///a', name: 'a newer', kind: 'folder', lastOpened: 30 },
        { uri: '', name: 'missing uri', lastOpened: 1 },
        { uri: 'file:///c', name: '', lastOpened: 1 },
        null,
        'nope',
        { uri: 'file:///d', name: 'd', kind: 'other', lastOpened: 'bad' },
      ],
    });
    expect(list.map((item) => [item.uri, item.name, item.kind, item.lastOpened])).toEqual([
      ['file:///a', 'a newer', 'folder', 30],
      ['file:///b', 'b', 'workspace', 20],
      ['file:///d', 'd', 'folder', 0],
    ]);
  });

  it('accepts a plain array and an empty or malformed payload', () => {
    expect(normalizeRecentProjects([project('file:///x', 5)])).toEqual([project('file:///x', 5)]);
    expect(normalizeRecentProjects(null)).toEqual([]);
    expect(normalizeRecentProjects({ projects: 'bad' })).toEqual([]);
  });

  it('sorts by most recent and caps the list length', () => {
    const many = Array.from({ length: RECENT_PROJECTS_LIMIT + 5 }, (_, index) =>
      project(`file:///p${index}`, index + 1),
    );
    const list = normalizeRecentProjects(many);
    expect(list).toHaveLength(RECENT_PROJECTS_LIMIT);
    expect(list[0].uri).toBe(`file:///p${RECENT_PROJECTS_LIMIT + 4}`);
    expect(list[list.length - 1].uri).toBe('file:///p5');
  });

  it('add moves an entry to the front with a fresh timestamp', () => {
    const list = [project('file:///b', 200, 'B'), project('file:///a', 100, 'A')];
    const next = addRecentProject(list, { uri: 'file:///b', name: 'B', kind: 'workspace' }, 300);
    expect(next).toEqual([
      { uri: 'file:///b', name: 'B', kind: 'workspace', lastOpened: 300 },
      { uri: 'file:///a', name: 'A', kind: 'folder', lastOpened: 100 },
    ]);
    expect(list).toHaveLength(2);
  });

  it('add keeps the list within the limit and remove drops one entry', () => {
    const full = Array.from({ length: RECENT_PROJECTS_LIMIT }, (_, index) =>
      project(`file:///p${index}`, RECENT_PROJECTS_LIMIT - index),
    );
    const added = addRecentProject(full, { uri: 'file:///new', name: 'new', kind: 'folder' }, 999);
    expect(added).toHaveLength(RECENT_PROJECTS_LIMIT);
    expect(added[0].uri).toBe('file:///new');
    expect(added.map((item) => item.uri)).not.toContain(`file:///p${RECENT_PROJECTS_LIMIT - 1}`);
    expect(removeRecentProject(added, 'file:///new').map((item) => item.uri)).toEqual(
      added.slice(1).map((item) => item.uri),
    );
  });
});

describe('shared data directory', () => {
  it('maps default and named profiles to the same User/.git-rebased directory', async () => {
    const { sharedDataDir } = await import('../src/host/sharedStorage');
    const contextFor = (fsPath: string) =>
      ({ globalStorageUri: { fsPath } }) as unknown as import('vscode').ExtensionContext;
    const base = '/home/user/.config/Code/User';
    const shared = `${base}/.git-rebased`;
    expect(sharedDataDir(contextFor(`${base}/globalStorage/thinkdream.git-rebased`))).toBe(shared);
    expect(
      sharedDataDir(contextFor(`${base}/profiles/abcd1234/globalStorage/thinkdream.git-rebased`)),
    ).toBe(shared);
    expect(sharedDataDir(contextFor('/unexpected/layout'))).toContain('git-rebased');
  });
});

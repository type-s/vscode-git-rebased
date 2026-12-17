export type RecentProjectKind = 'folder' | 'workspace';

export interface RecentProject {
  /** Serialized workspace folder or workspace file URI. */
  uri: string;
  name: string;
  kind: RecentProjectKind;
  lastOpened: number;
}

export const RECENT_PROJECTS_LIMIT = 10;

export interface RecentProjectInput {
  uri: string;
  name: string;
  kind: RecentProjectKind;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Validate stored JSON and return a clean, de-duplicated list ordered by recency. */
export function normalizeRecentProjects(value: unknown): RecentProject[] {
  const raw = Array.isArray(value)
    ? value
    : isRecord(value) && Array.isArray(value.projects)
      ? value.projects
      : [];
  const byUri = new Map<string, RecentProject>();
  for (const item of raw) {
    if (!isRecord(item)) {
      continue;
    }
    const uri = typeof item.uri === 'string' ? item.uri.trim() : '';
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    if (!uri || !name) {
      continue;
    }
    const lastOpened =
      typeof item.lastOpened === 'number' && Number.isFinite(item.lastOpened)
        ? item.lastOpened
        : 0;
    const project: RecentProject = {
      uri,
      name,
      kind: item.kind === 'workspace' ? 'workspace' : 'folder',
      lastOpened,
    };
    const existing = byUri.get(uri);
    if (!existing || project.lastOpened > existing.lastOpened) {
      byUri.set(uri, project);
    }
  }
  return [...byUri.values()]
    .sort((a, b) => b.lastOpened - a.lastOpened)
    .slice(0, RECENT_PROJECTS_LIMIT);
}

/** Move an entry to the front of the list and drop any older duplicate. */
export function addRecentProject(
  list: readonly RecentProject[],
  entry: RecentProjectInput,
  now: number = Date.now(),
): RecentProject[] {
  const next: RecentProject = {
    uri: entry.uri,
    name: entry.name,
    kind: entry.kind,
    lastOpened: now,
  };
  return [next, ...list.filter((item) => item.uri !== entry.uri)].slice(
    0,
    RECENT_PROJECTS_LIMIT,
  );
}

export function removeRecentProject(
  list: readonly RecentProject[],
  uri: string,
): RecentProject[] {
  return list.filter((item) => item.uri !== uri);
}

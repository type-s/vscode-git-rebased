import {
  getRevisionInfo,
  isBinaryBuffer,
  readBlob,
  runGitBuffer,
  runGitText,
} from './git';
import { decodeText } from './text';
import type {
  HistoryCommitInfo,
  HistoryCommitFileInfo,
  HistoryFileStatus,
  RevisionInfo,
} from '../shared/protocol';

export const HISTORY_PAGE_SIZE = 50;
export const HISTORY_MAX_LIMIT = 1000;

const LOG_FORMAT = '%H%x00%h%x00%P%x00%an%x00%aI%x00%D%x00%s%x00%B';
const COMMIT_HASH_RE = /^[0-9a-fA-F]{4,64}$/;

export interface HistoryLogResult {
  commits: HistoryCommitInfo[];
  hasMore: boolean;
}

export interface CommitSummary {
  hash: string;
  shortHash: string;
  parents: string[];
  subject: string;
}

export interface CommitFileContent {
  exists: boolean;
  binary: boolean;
  lines: string[];
}

export interface MergeReviewInputs {
  summary: CommitSummary;
  left: CommitFileContent;
  right: CommitFileContent;
  result: CommitFileContent;
  leftInfo: RevisionInfo;
  rightInfo: RevisionInfo;
  binary: boolean;
}

export interface NativeGitUriInfo {
  /** Absolute file path stored in the git URI query. */
  path: string;
  /** Full commit hash stored in the git URI query. */
  ref: string;
}

/**
 * Parse a `git:` document URI created by VS Code's built-in Git extension, e.g.
 * a diff opened from a Source Control Graph history item. Only commit hashes
 * are accepted; pseudo refs such as `~` or `:1` return null.
 */
export function parseNativeGitObjectUri(
  uri: { scheme?: string; query?: string } | undefined,
): NativeGitUriInfo | null {
  if (!uri || uri.scheme !== 'git' || typeof uri.query !== 'string' || !uri.query) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(uri.query);
  } catch {
    try {
      parsed = JSON.parse(decodeURIComponent(uri.query));
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== 'object') {
    return null;
  }
  const record = parsed as Record<string, unknown>;
  if (
    typeof record.path !== 'string' ||
    !record.path ||
    typeof record.ref !== 'string' ||
    !COMMIT_HASH_RE.test(record.ref)
  ) {
    return null;
  }
  return { path: record.path, ref: record.ref };
}

function assertCommitHash(commit: string): string {
  const value = commit.trim();
  if (!COMMIT_HASH_RE.test(value)) {
    throw new Error('Invalid commit hash.');
  }
  return value;
}

function splitNul(output: string): string[] {
  return output.split('\0').filter((entry) => entry.length > 0);
}

const CO_AUTHOR_LINE_RE = /^\s*co-authored-by\s*:\s*(.+?)\s*$/i;
const AUTHOR_EMAIL_RE = /^(.*?)\s*<[^<>]*>$/;

/**
 * Extract display names from `Co-authored-by:` trailers in a commit message.
 * The subject line is ignored so a subject starting with the trailer key is
 * not mistaken for a co-author. Duplicate names are removed.
 */
export function parseCoAuthors(message: string): string[] {
  const lines = message.split(/\r?\n/);
  const seen = new Set<string>();
  const authors: string[] = [];
  for (let i = 1; i < lines.length; i += 1) {
    const match = CO_AUTHOR_LINE_RE.exec(lines[i]);
    if (!match) {
      continue;
    }
    const raw = match[1].trim();
    if (!raw) {
      continue;
    }
    const emailMatch = AUTHOR_EMAIL_RE.exec(raw);
    const name = (emailMatch && emailMatch[1].trim()) || raw;
    const key = name.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    authors.push(name);
  }
  return authors;
}

/** Parse the output of `git log -z --format=<LOG_FORMAT>`. */
export function parseGitLog(output: string): HistoryCommitInfo[] {
  const tokens = output.split('\0');
  const commits: HistoryCommitInfo[] = [];
  for (let i = 0; i + 7 < tokens.length; i += 8) {
    const hash = tokens[i].trim();
    if (!hash) {
      break;
    }
    const shortHash = tokens[i + 1].trim() || hash.slice(0, 7);
    const parents = tokens[i + 2]
      .trim()
      .split(/\s+/)
      .filter((entry) => entry.length > 0);
    const author = tokens[i + 3];
    const date = tokens[i + 4];
    const refs = tokens[i + 5]
      .split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
    const subject = tokens[i + 6].replace(/\r?\n$/, '');
    const coAuthors = parseCoAuthors(tokens[i + 7] ?? '').filter(
      (name) => name.toLowerCase() !== author.trim().toLowerCase(),
    );
    commits.push({
      hash,
      shortHash,
      parents,
      author,
      ...(coAuthors.length > 0 ? { coAuthors } : {}),
      date,
      subject,
      refs,
    });
  }
  return commits;
}

export function normalizeHistoryLimit(limit: number): number {
  if (!Number.isFinite(limit)) {
    return HISTORY_PAGE_SIZE;
  }
  return Math.min(HISTORY_MAX_LIMIT, Math.max(1, Math.floor(limit)));
}

/** Read recent commits reachable from HEAD in date order, newest first. */
export async function readHistoryLog(
  root: string,
  limit: number = HISTORY_PAGE_SIZE,
): Promise<HistoryLogResult> {
  const max = normalizeHistoryLimit(limit);
  const result = await runGitBuffer(
    root,
    [
      'log',
      '-z',
      '--decorate=short',
      `--format=${LOG_FORMAT}`,
      `--max-count=${max + 1}`,
    ],
    { allowFailure: true },
  );
  if (result.code !== 0) {
    return { commits: [], hasMore: false };
  }
  const commits = parseGitLog(result.stdout.toString('utf8'));
  return { commits: commits.slice(0, max), hasMore: commits.length > max };
}

/** Read the full hash, short hash, parents and subject for one commit. */
export async function readCommitSummary(
  root: string,
  commit: string,
): Promise<CommitSummary> {
  const hash = assertCommitHash(commit);
  const output = (
    await runGitText(root, [
      'log',
      '-1',
      '--format=%H%x1f%h%x1f%P%x1f%s',
      hash,
      '--',
    ])
  ).trim();
  const [fullHash, shortHash, parentsRaw, ...subjectParts] = output.split('\x1f');
  if (!fullHash) {
    throw new Error('Commit not found.');
  }
  return {
    hash: fullHash,
    shortHash: shortHash || fullHash.slice(0, 7),
    parents: (parentsRaw ?? '')
      .split(/\s+/)
      .filter((entry) => entry.length > 0),
    subject: subjectParts.join('\x1f'),
  };
}

async function readDiffNames(root: string, args: string[]): Promise<string[]> {
  const result = await runGitBuffer(root, args, { allowFailure: true });
  if (result.code !== 0) {
    return [];
  }
  return splitNul(result.stdout.toString('utf8'));
}

function mapFileStatus(raw: string): HistoryFileStatus {
  const code = raw.charAt(0).toUpperCase();
  if (code === 'A') return 'added';
  if (code === 'D') return 'deleted';
  if (code === 'R' || code === 'C') return 'renamed';
  return 'modified';
}

function comparePaths(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function fileInfo(
  path: string,
  status: HistoryFileStatus,
  oldPath?: string,
): HistoryCommitFileInfo {
  const index = path.lastIndexOf('/');
  return {
    path,
    name: index >= 0 ? path.slice(index + 1) : path,
    directory: index > 0 ? path.slice(0, index) : '',
    status,
    ...(oldPath ? { oldPath } : {}),
  };
}

/**
 * Files handled by a merge commit: every file whose merged result differs from
 * all parents (combined diff) plus files modified on both sides since their
 * merge base (for conflicts resolved entirely to one parent).
 */
export async function readMergeCommitFiles(
  root: string,
  commit: string,
): Promise<HistoryCommitFileInfo[]> {
  const summary = await readCommitSummary(root, commit);
  if (summary.parents.length < 2) {
    return [];
  }
  const [leftParent, rightParent] = summary.parents;
  const combined = await readDiffNames(root, [
    'diff-tree',
    '--cc',
    '-r',
    '--name-only',
    '--no-commit-id',
    '-z',
    summary.hash,
  ]);

  const bothChanged: string[] = [];
  const mergeBaseResult = await runGitBuffer(root, ['merge-base', leftParent, rightParent], {
    allowFailure: true,
  });
  const mergeBase = mergeBaseResult.code === 0 ? mergeBaseResult.stdout.toString('utf8').trim() : '';
  if (mergeBase) {
    const [leftNames, rightNames] = await Promise.all([
      readDiffNames(root, [
        'diff-tree',
        '-r',
        '--name-only',
        '--no-commit-id',
        '-z',
        mergeBase,
        leftParent,
      ]),
      readDiffNames(root, [
        'diff-tree',
        '-r',
        '--name-only',
        '--no-commit-id',
        '-z',
        mergeBase,
        rightParent,
      ]),
    ]);
    const rightSet = new Set(rightNames);
    for (const path of leftNames) {
      if (rightSet.has(path)) {
        bothChanged.push(path);
      }
    }
  }

  const paths = [...new Set([...combined, ...bothChanged])].sort(comparePaths);
  if (paths.length === 0) {
    return [];
  }

  const statuses = new Map<string, HistoryFileStatus>();
  const statusResult = await runGitBuffer(
    root,
    [
      'diff-tree',
      '-r',
      '--name-status',
      '--no-commit-id',
      '--no-renames',
      '-z',
      leftParent,
      summary.hash,
      '--',
      ...paths,
    ],
    { allowFailure: true },
  );
  if (statusResult.code === 0) {
    const tokens = statusResult.stdout.toString('utf8').split('\0');
    for (let i = 0; i + 1 < tokens.length; i += 2) {
      const statusToken = tokens[i];
      const path = tokens[i + 1];
      if (statusToken && path) {
        statuses.set(path, mapFileStatus(statusToken));
      }
    }
  }

  return paths.map((path) => fileInfo(path, statuses.get(path) ?? 'modified'));
}

/**
 * Files changed by a regular commit relative to its first parent (or the
 * empty tree for a root commit), including rename detection.
 */
export async function readCommitChangedFiles(
  root: string,
  commit: string,
): Promise<HistoryCommitFileInfo[]> {
  const summary = await readCommitSummary(root, commit);
  const parent = summary.parents[0];
  const args = parent
    ? [
        'diff-tree',
        '-r',
        '--name-status',
        '--no-commit-id',
        '-z',
        '--find-renames',
        parent,
        summary.hash,
      ]
    : [
        'diff-tree',
        '--root',
        '-r',
        '--name-status',
        '--no-commit-id',
        '-z',
        '--find-renames',
        summary.hash,
      ];
  const result = await runGitBuffer(root, args, { allowFailure: true });
  if (result.code !== 0) {
    return [];
  }
  const tokens = result.stdout.toString('utf8').split('\0');
  const files: HistoryCommitFileInfo[] = [];
  let i = 0;
  while (i < tokens.length) {
    const raw = tokens[i++];
    if (!raw) {
      continue;
    }
    const code = raw.charAt(0).toUpperCase();
    if (code === 'R' || code === 'C') {
      const oldPath = tokens[i++];
      const newPath = tokens[i++];
      if (!newPath) {
        continue;
      }
      files.push(
        fileInfo(newPath, code === 'R' ? 'renamed' : 'added', oldPath || undefined),
      );
    } else {
      const path = tokens[i++];
      if (!path) {
        continue;
      }
      const status: HistoryFileStatus =
        code === 'A'
          ? 'added'
          : code === 'D'
            ? 'deleted'
            : code === 'R'
              ? 'renamed'
              : 'modified';
      files.push(fileInfo(path, status));
    }
  }
  return files.sort((a, b) => comparePaths(a.path, b.path));
}

/** Read a file's normalized lines at a commit; missing files yield empty content. */
export async function readCommitFile(
  root: string,
  commit: string,
  relPath: string,
): Promise<CommitFileContent> {
  const hash = assertCommitHash(commit);
  const listing = await runGitBuffer(root, ['ls-tree', '-z', hash, '--', relPath], {
    allowFailure: true,
  });
  if (listing.code !== 0) {
    return { exists: false, binary: false, lines: [] };
  }
  const entry = splitNul(listing.stdout.toString('utf8'))[0];
  if (!entry) {
    return { exists: false, binary: false, lines: [] };
  }
  const tab = entry.indexOf('\t');
  const header = tab >= 0 ? entry.slice(0, tab) : entry;
  const [, type, blobHash] = header.split(/\s+/);
  if (!blobHash || type !== 'blob') {
    return { exists: false, binary: false, lines: [] };
  }
  const buffer = await readBlob(root, blobHash);
  const binary = isBinaryBuffer(buffer);
  return {
    exists: true,
    binary,
    lines: binary ? [] : decodeText(buffer).lines,
  };
}

/** Gather left parent, right parent and merge result contents for three-pane review. */
export async function loadMergeReviewInputs(
  root: string,
  commit: string,
  relPath: string,
): Promise<MergeReviewInputs> {
  const summary = await readCommitSummary(root, commit);
  if (summary.parents.length < 2) {
    throw new Error('NOT_MERGE');
  }
  const [leftParent, rightParent] = summary.parents;
  const [left, right, result, leftInfo, rightInfo] = await Promise.all([
    readCommitFile(root, leftParent, relPath),
    readCommitFile(root, rightParent, relPath),
    readCommitFile(root, summary.hash, relPath),
    getRevisionInfo(root, leftParent.slice(0, 7), leftParent),
    getRevisionInfo(root, rightParent.slice(0, 7), rightParent),
  ]);
  const binary = [left, right, result].some((file) => file.exists && file.binary);
  return { summary, left, right, result, leftInfo, rightInfo, binary };
}

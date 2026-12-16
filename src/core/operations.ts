import { promises as fs } from 'node:fs';
import { absolutePathFor, readRemotes, runGitBuffer, runGitText } from './git';
import { FETCH_TIMEOUT_MS } from './remotes';
import { readWorktreeStatus } from './worktree';

export type PullStrategy = 'merge' | 'rebase' | 'ff-only';

export type OperationErrorCode =
  | 'EMPTY_MESSAGE'
  | 'NO_CHANGES'
  | 'UNRESOLVED_CONFLICTS'
  | 'DETACHED_HEAD'
  | 'NO_REMOTE';

export class OperationError extends Error {
  readonly code: OperationErrorCode;

  constructor(code: OperationErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'OperationError';
    this.code = code;
  }
}

export interface CommitOptions {
  message: string;
  amend?: boolean;
  /** Repository-relative paths selected for the commit. */
  paths?: string[];
  /** Commit every committable change regardless of `paths` (used during merge/rebase). */
  forceAll?: boolean;
}

export interface CommitResult {
  hash: string;
  shortHash: string;
  subject: string;
  message: string;
}

export interface PushResult {
  pushed: boolean;
  branch: string;
  remote?: string;
  setUpstream: boolean;
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

/**
 * Commit the selected working-tree changes (IntelliJ's commit tool window commits
 * checked files without requiring a separate staging step).
 */
export async function commitChanges(root: string, options: CommitOptions): Promise<CommitResult> {
  const message = options.message.trim();
  if (!message) {
    throw new OperationError('EMPTY_MESSAGE');
  }
  const status = await readWorktreeStatus(root);
  if (status.files.some((file) => file.status === 'conflicted')) {
    throw new OperationError('UNRESOLVED_CONFLICTS');
  }
  if (options.amend && !status.hasHead) {
    throw new OperationError('NO_CHANGES', 'There is no commit to amend.');
  }

  const committable = status.files;
  const requested = new Set(options.paths ?? []);
  const selected = options.forceAll
    ? committable
    : committable.filter((file) => requested.has(file.path));

  if (selected.length === 0 && !options.amend) {
    throw new OperationError('NO_CHANGES');
  }

  const selectedKeys = new Set(selected.map((file) => file.path));

  // Unstage previously staged files that the user did not select so they are
  // not picked up by `git commit`.
  const unstagePaths = new Set<string>();
  for (const file of committable) {
    if (!selectedKeys.has(file.path) && file.staged) {
      unstagePaths.add(file.path);
      if (file.origPath) {
        unstagePaths.add(file.origPath);
      }
    }
  }
  if (unstagePaths.size > 0) {
    const list = [...unstagePaths];
    for (const part of chunk(list, 200)) {
      if (status.hasHead) {
        await runGitText(root, ['reset', '-q', 'HEAD', '--', ...part]);
      } else {
        await runGitText(root, [
          'rm',
          '--cached',
          '-q',
          '-r',
          '--ignore-unmatch',
          '--',
          ...part,
        ]);
      }
    }
  }

  // Stage the selected files (additions, modifications, deletions and renames).
  const stagePaths = new Set<string>();
  for (const file of selected) {
    stagePaths.add(file.path);
  }
  if (stagePaths.size > 0) {
    const list = [...stagePaths];
    for (const part of chunk(list, 200)) {
      await runGitText(root, ['add', '-A', '--', ...part]);
    }
  }

  const args = ['commit'];
  if (options.amend) {
    args.push('--amend');
  }
  args.push('-m', message);
  await runGitText(root, args);

  const hash = (await runGitText(root, ['rev-parse', 'HEAD'])).trim();
  const shortHash = (await runGitText(root, ['rev-parse', '--short', 'HEAD'])).trim();
  const subject = message.split(/\r?\n/, 1)[0] ?? message;
  return { hash, shortHash, subject, message };
}

/** Push the current branch, setting the upstream to origin (or the first remote) when missing. */
export async function pushChanges(root: string): Promise<PushResult> {
  const branchResult = await runGitBuffer(root, ['symbolic-ref', '--short', '-q', 'HEAD'], {
    allowFailure: true,
  });
  const branch = branchResult.code === 0 ? branchResult.stdout.toString('utf8').trim() : '';
  if (!branch) {
    throw new OperationError('DETACHED_HEAD');
  }

  const upstreamResult = await runGitBuffer(
    root,
    ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'],
    { allowFailure: true },
  );
  const upstream = upstreamResult.code === 0 ? upstreamResult.stdout.toString('utf8').trim() : '';

  if (upstream) {
    await runGitText(root, ['push']);
    return { pushed: true, branch, setUpstream: false };
  }

  const remotes = await readRemotes(root);
  if (remotes.length === 0) {
    throw new OperationError('NO_REMOTE');
  }
  const remote = remotes.find((item) => item.name === 'origin') ?? remotes[0];
  await runGitText(root, ['push', '--set-upstream', '--', remote.name, branch]);
  return { pushed: true, branch, remote: remote.name, setUpstream: true };
}

export async function pullChanges(root: string, strategy: PullStrategy = 'merge'): Promise<string> {
  const args = ['pull'];
  if (strategy === 'rebase') {
    args.push('--rebase');
  } else if (strategy === 'ff-only') {
    args.push('--ff-only');
  } else {
    args.push('--no-rebase');
  }
  return runGitText(root, args);
}

export async function fetchAllRemotes(root: string): Promise<void> {
  const remotes = await readRemotes(root);
  if (remotes.length === 0) {
    throw new OperationError('NO_REMOTE');
  }
  await runGitText(root, ['fetch', '--all'], { timeoutMs: FETCH_TIMEOUT_MS });
}

/** Discard local changes for the given paths (IDEA's Rollback). */
export async function rollbackPaths(root: string, paths: readonly string[]): Promise<void> {
  const status = await readWorktreeStatus(root);
  const byPath = new Map(status.files.map((file) => [file.path, file]));
  for (const relPath of [...new Set(paths)]) {
    const file = byPath.get(relPath);
    if (!file) {
      continue;
    }
    if (file.status === 'conflicted') {
      throw new OperationError('UNRESOLVED_CONFLICTS');
    }
    const abs = absolutePathFor(root, relPath);
    if (file.status === 'untracked') {
      await fs.rm(abs, { force: true });
      continue;
    }
    if (file.status === 'renamed' && file.origPath) {
      await runGitText(root, ['rm', '-f', '-q', '--ignore-unmatch', '--', relPath]);
      await fs.rm(abs, { force: true });
      await runGitText(root, [
        'restore',
        '--source=HEAD',
        '--staged',
        '--worktree',
        '--',
        file.origPath,
      ]);
      continue;
    }
    if (
      file.indexStatus === 'A' ||
      file.status === 'added' ||
      (!status.hasHead && file.staged)
    ) {
      await runGitText(root, ['rm', '-f', '-q', '--ignore-unmatch', '--', relPath]);
      await fs.rm(abs, { force: true });
      continue;
    }
    await runGitText(root, [
      'restore',
      '--source=HEAD',
      '--staged',
      '--worktree',
      '--',
      relPath,
    ]);
  }
}

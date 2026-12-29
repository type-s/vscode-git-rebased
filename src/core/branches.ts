import {
  GitError,
  compareRemoteNames,
  inspectRepo,
  parseLsFilesUnmerged,
  readRemotes,
  runGitBuffer,
  runGitText,
} from './git';
import { readWorktreeStatus } from './worktree';
import type {
  BranchCheckoutStrategy,
  BranchCheckoutTarget,
  LocalBranchInfo,
  OperationKind,
  RemoteBranchInfo,
} from '../shared/protocol';

const LOCAL_FORMAT =
  '%(HEAD)%00%(refname:short)%00%(upstream:short)%00%(upstream:track,nobracket)%00%(objectname:short)%00%(subject)%00%(committerdate:iso-strict)';
const REMOTE_FORMAT =
  '%(refname)%00%(symref)%00%(objectname:short)%00%(subject)%00%(committerdate:iso-strict)';

export interface BranchStateData {
  detached: boolean;
  currentBranch: string;
  currentCommitShort?: string;
  local: LocalBranchInfo[];
  remote: RemoteBranchInfo[];
}

export type BranchCheckoutFailureCode = 'CONFLICT' | 'BLOCKED' | 'NOT_FOUND' | 'FAILED';

export class BranchCheckoutError extends Error {
  readonly code: BranchCheckoutFailureCode;
  readonly conflictPaths: string[];
  readonly operationKind?: OperationKind;

  constructor(
    code: BranchCheckoutFailureCode,
    message: string,
    details: { conflictPaths?: string[]; operationKind?: OperationKind } = {},
  ) {
    super(message);
    this.name = 'BranchCheckoutError';
    this.code = code;
    this.conflictPaths = details.conflictPaths ?? [];
    this.operationKind = details.operationKind;
  }
}

export interface BranchCheckoutResult {
  branch: string;
  createdTracking: boolean;
  upstream?: string;
  stashConflictPaths?: string[];
  warning?: string;
}

export type BranchMergeFailureCode = 'BLOCKED' | 'DETACHED' | 'NOT_FOUND' | 'FAILED';

export class BranchMergeError extends Error {
  readonly code: BranchMergeFailureCode;
  readonly operationKind?: OperationKind;

  constructor(
    code: BranchMergeFailureCode,
    message: string,
    details: { operationKind?: OperationKind } = {},
  ) {
    super(message);
    this.name = 'BranchMergeError';
    this.code = code;
    this.operationKind = details.operationKind;
  }
}

export interface BranchMergeResult {
  branch: string;
  alreadyUpToDate: boolean;
  conflicts: string[];
}

export type BranchCreateFailureCode = 'INVALID' | 'EXISTS' | 'BLOCKED' | 'FAILED';

export class BranchCreateError extends Error {
  readonly code: BranchCreateFailureCode;
  readonly operationKind?: OperationKind;

  constructor(
    code: BranchCreateFailureCode,
    message: string,
    details: { operationKind?: OperationKind } = {},
  ) {
    super(message);
    this.name = 'BranchCreateError';
    this.code = code;
    this.operationKind = details.operationKind;
  }
}

export interface BranchCreateResult {
  branch: string;
}

/**
 * Check a branch name against Git's ref-format rules (mirrors
 * `git check-ref-format --branch`) for immediate input validation.
 */
export function isValidBranchName(name: string): boolean {
  if (!name || name === '@' || name === 'HEAD') {
    return false;
  }
  if (
    name.startsWith('-') ||
    name.startsWith('/') ||
    name.endsWith('/') ||
    name.endsWith('.')
  ) {
    return false;
  }
  if (name.includes('..') || name.includes('//') || name.includes('@{')) {
    return false;
  }
  if (/[\x00-\x20\x7f~^:?*\[\\]/.test(name)) {
    return false;
  }
  for (const part of name.split('/')) {
    if (!part || part.startsWith('.') || part.endsWith('.lock')) {
      return false;
    }
  }
  return true;
}

export function branchTargetLabel(target: BranchCheckoutTarget): string {
  return target.kind === 'local' ? target.name : `${target.remote}/${target.branch}`;
}

function parseTracking(track: string): { ahead: number; behind: number; gone: boolean } {
  const aheadMatch = /ahead (\d+)/.exec(track);
  const behindMatch = /behind (\d+)/.exec(track);
  return {
    ahead: aheadMatch ? Number(aheadMatch[1]) : 0,
    behind: behindMatch ? Number(behindMatch[1]) : 0,
    gone: /\bgone\b/.test(track),
  };
}

export function parseLocalBranchRefs(output: string): LocalBranchInfo[] {
  const branches: LocalBranchInfo[] = [];
  for (const line of output.split('\n')) {
    if (!line) {
      continue;
    }
    const fields = line.split('\0');
    if (fields.length < 7) {
      continue;
    }
    const current = fields[0].trim() === '*';
    const name = fields[1].trim();
    if (!name) {
      continue;
    }
    const upstream = fields[2].trim();
    const tracking = parseTracking(fields[3].trim());
    branches.push({
      name,
      current,
      ...(upstream ? { upstream } : {}),
      ahead: tracking.ahead,
      behind: tracking.behind,
      gone: tracking.gone,
      shortHash: fields[4].trim(),
      subject: fields[5],
      date: fields[6].trim(),
    });
  }
  branches.sort((a, b) => {
    if (a.current !== b.current) {
      return a.current ? -1 : 1;
    }
    return a.name.localeCompare(b.name);
  });
  return branches;
}

export function parseRemoteBranchRefs(
  output: string,
  remotes: readonly { name: string }[],
  localNames: ReadonlySet<string>,
  currentUpstream: string | undefined,
): RemoteBranchInfo[] {
  const remoteNames = remotes
    .map((remote) => remote.name)
    .sort((a, b) => b.length - a.length || a.localeCompare(b));
  const branches: RemoteBranchInfo[] = [];
  for (const line of output.split('\n')) {
    if (!line) {
      continue;
    }
    const fields = line.split('\0');
    if (fields.length < 5) {
      continue;
    }
    const ref = fields[0].trim();
    const symref = fields[1].trim();
    if (symref || !ref.startsWith('refs/remotes/')) {
      continue;
    }
    const rest = ref.slice('refs/remotes/'.length);
    let remote = remoteNames.find((name) => rest.startsWith(`${name}/`));
    if (!remote) {
      const slash = rest.indexOf('/');
      if (slash <= 0) {
        continue;
      }
      remote = rest.slice(0, slash);
    }
    const branch = rest.slice(remote.length + 1);
    if (!branch) {
      continue;
    }
    const displayName = `${remote}/${branch}`;
    branches.push({
      remote,
      branch,
      displayName,
      ref,
      currentUpstream: displayName === currentUpstream,
      localExists: localNames.has(branch),
      shortHash: fields[2].trim(),
      subject: fields[3],
      date: fields[4].trim(),
    });
  }
  branches.sort(
    (a, b) =>
      compareRemoteNames(a.remote, b.remote) || a.branch.localeCompare(b.branch),
  );
  return branches;
}

export async function readBranches(root: string): Promise<BranchStateData> {
  const [localResult, remoteResult, remotes, headResult] = await Promise.all([
    runGitBuffer(root, ['for-each-ref', `--format=${LOCAL_FORMAT}`, 'refs/heads'], {
      allowFailure: true,
    }),
    runGitBuffer(root, ['for-each-ref', `--format=${REMOTE_FORMAT}`, 'refs/remotes'], {
      allowFailure: true,
    }),
    readRemotes(root),
    runGitBuffer(root, ['symbolic-ref', '--short', '-q', 'HEAD'], { allowFailure: true }),
  ]);
  const local = localResult.code === 0
    ? parseLocalBranchRefs(localResult.stdout.toString('utf8'))
    : [];
  const headBranch = headResult.code === 0 ? headResult.stdout.toString('utf8').trim() : '';
  const currentLocal = local.find((branch) => branch.name === headBranch);
  if (currentLocal && !currentLocal.current) {
    currentLocal.current = true;
    local.sort((a, b) => {
      if (a.current !== b.current) {
        return a.current ? -1 : 1;
      }
      return a.name.localeCompare(b.name);
    });
  }
  const remote = remoteResult.code === 0
    ? parseRemoteBranchRefs(
        remoteResult.stdout.toString('utf8'),
        remotes,
        new Set(local.map((branch) => branch.name)),
        currentLocal?.upstream,
      )
    : [];
  let currentCommitShort: string | undefined;
  if (!headBranch) {
    const shortHash = await runGitBuffer(root, ['rev-parse', '--short', 'HEAD'], {
      allowFailure: true,
    });
    if (shortHash.code === 0) {
      currentCommitShort = shortHash.stdout.toString('utf8').trim() || undefined;
    }
  }
  return {
    detached: !headBranch,
    currentBranch: headBranch,
    ...(currentCommitShort ? { currentCommitShort } : {}),
    local,
    remote,
  };
}

export function parseCheckoutConflictPaths(stderr: string): string[] {
  const paths: string[] = [];
  let collecting = false;
  for (const line of stderr.split(/\r?\n/)) {
    if (/would be overwritten by (?:checkout|switch|merge)/i.test(line)) {
      collecting = true;
      continue;
    }
    if (!collecting) {
      continue;
    }
    if (line.startsWith('\t')) {
      const item = line.slice(1).replace(/\r$/, '');
      if (item) {
        paths.push(item);
      }
      continue;
    }
    if (line.trim() === '') {
      continue;
    }
    break;
  }
  return [...new Set(paths)];
}

async function refExists(root: string, fullRef: string): Promise<boolean> {
  const result = await runGitBuffer(root, ['show-ref', '--verify', '--quiet', fullRef], {
    allowFailure: true,
  });
  return result.code === 0;
}

interface ResolvedTarget {
  localName: string;
  createdTracking: boolean;
  remoteShort?: string;
}

async function resolveTarget(
  root: string,
  target: BranchCheckoutTarget,
): Promise<ResolvedTarget> {
  if (target.kind === 'local') {
    if (!target.name || !(await refExists(root, `refs/heads/${target.name}`))) {
      throw new BranchCheckoutError('NOT_FOUND', `Branch '${target.name}' not found.`);
    }
    return { localName: target.name, createdTracking: false };
  }
  if (!target.remote || !target.branch) {
    throw new BranchCheckoutError(
      'NOT_FOUND',
      `Remote branch '${branchTargetLabel(target)}' not found.`,
    );
  }
  const remoteRef = `refs/remotes/${target.remote}/${target.branch}`;
  if (!(await refExists(root, remoteRef))) {
    throw new BranchCheckoutError(
      'NOT_FOUND',
      `Remote branch '${branchTargetLabel(target)}' not found.`,
    );
  }
  const localExists = await refExists(root, `refs/heads/${target.branch}`);
  return {
    localName: target.branch,
    createdTracking: !localExists,
    remoteShort: `${target.remote}/${target.branch}`,
  };
}

async function readConflictPaths(root: string): Promise<string[]> {
  const result = await runGitBuffer(root, ['ls-files', '-u', '-z'], { allowFailure: true });
  if (result.code !== 0) {
    return [];
  }
  return parseLsFilesUnmerged(result.stdout.toString('utf8'))
    .map((entry) => entry.path)
    .sort((a, b) => a.localeCompare(b));
}

function errorText(error: unknown): string {
  if (error instanceof GitError) {
    return error.stderr || error.message;
  }
  return error instanceof Error ? error.message : String(error);
}

function checkoutFailureFromError(error: unknown): BranchCheckoutError {
  if (error instanceof BranchCheckoutError) {
    return error;
  }
  const stderr = errorText(error);
  if (/would be overwritten by (?:checkout|switch|merge)|untracked working tree files would be overwritten|local changes.*would be overwritten/i.test(stderr)) {
    return new BranchCheckoutError('CONFLICT', stderr, {
      conflictPaths: parseCheckoutConflictPaths(stderr),
    });
  }
  if (/cannot switch branch while|cannot switch.*unmerged|unmerged files/i.test(stderr)) {
    return new BranchCheckoutError('BLOCKED', stderr, { operationKind: 'generic' });
  }
  return new BranchCheckoutError('FAILED', stderr);
}

async function runSwitch(
  root: string,
  target: ResolvedTarget,
): Promise<void> {
  const args =
    target.createdTracking && target.remoteShort
      ? ['switch', '--create', target.localName, '--track', target.remoteShort]
      : ['switch', target.localName];
  try {
    await runGitText(root, args);
  } catch (error) {
    let mapped = checkoutFailureFromError(error);
    if (mapped.code === 'CONFLICT' && mapped.conflictPaths.length === 0) {
      try {
        const status = await readWorktreeStatus(root);
        mapped = new BranchCheckoutError('CONFLICT', mapped.message, {
          conflictPaths: status.files.map((file) => file.path),
        });
      } catch {
        // keep the paths empty
      }
    }
    throw mapped;
  }
}

async function restoreStash(
  root: string,
): Promise<{ conflictPaths: string[]; error?: string }> {
  const indexPop = await runGitBuffer(root, ['stash', 'pop', '--index'], { allowFailure: true });
  if (indexPop.code === 0) {
    return { conflictPaths: [] };
  }
  const conflictsAfterIndex = await readConflictPaths(root);
  if (conflictsAfterIndex.length > 0) {
    return { conflictPaths: conflictsAfterIndex };
  }
  const status = await readWorktreeStatus(root);
  if (status.files.length === 0) {
    const plainPop = await runGitBuffer(root, ['stash', 'pop'], { allowFailure: true });
    if (plainPop.code === 0) {
      return { conflictPaths: [] };
    }
    const conflicts = await readConflictPaths(root);
    if (conflicts.length > 0) {
      return { conflictPaths: conflicts };
    }
    return {
      conflictPaths: [],
      error:
        (plainPop.stderr || plainPop.stdout.toString('utf8') || indexPop.stderr || '').trim() ||
        'Could not restore stashed changes.',
    };
  }
  return {
    conflictPaths: [],
    error:
      (indexPop.stderr || indexPop.stdout.toString('utf8') || '').trim() ||
      'Could not restore stashed changes.',
  };
}

export async function checkoutBranch(
  root: string,
  target: BranchCheckoutTarget,
  strategy: BranchCheckoutStrategy = 'direct',
): Promise<BranchCheckoutResult> {
  const resolved = await resolveTarget(root, target);
  const headResult = await runGitBuffer(root, ['symbolic-ref', '--short', '-q', 'HEAD'], {
    allowFailure: true,
  });
  const currentBranch =
    headResult.code === 0 ? headResult.stdout.toString('utf8').trim() : '';
  if (currentBranch && currentBranch === resolved.localName) {
    return { branch: resolved.localName, createdTracking: false };
  }

  const inspection = await inspectRepo(root);
  if (inspection.operation.kind !== 'none' || inspection.conflicts.length > 0) {
    throw new BranchCheckoutError('BLOCKED', 'A Git operation is in progress.', {
      operationKind: inspection.operation.kind === 'none' ? 'generic' : inspection.operation.kind,
    });
  }

  if (strategy === 'force') {
    const hasHead = await runGitBuffer(root, ['rev-parse', '--verify', '-q', 'HEAD'], {
      allowFailure: true,
    });
    if (hasHead.code === 0) {
      await runGitText(root, ['reset', '--hard', 'HEAD']);
    }
    await runGitText(root, ['clean', '-fd']);
    await runSwitch(root, resolved);
    return {
      branch: resolved.localName,
      createdTracking: resolved.createdTracking,
      ...(resolved.createdTracking && resolved.remoteShort
        ? { upstream: resolved.remoteShort }
        : {}),
    };
  }

  if (strategy === 'smart') {
    const status = await readWorktreeStatus(root);
    if (status.files.length > 0) {
      const stash = await runGitBuffer(
        root,
        [
          'stash',
          'push',
          '--include-untracked',
          '-m',
          `git-rebased: auto-stash before switching to ${resolved.localName}`,
        ],
        { allowFailure: true },
      );
      if (stash.code !== 0) {
        throw new BranchCheckoutError(
          'FAILED',
          stash.stderr || stash.stdout.toString('utf8') || 'Could not stash local changes.',
        );
      }
      try {
        await runSwitch(root, resolved);
      } catch (error) {
        await runGitBuffer(root, ['stash', 'pop'], { allowFailure: true });
        throw error;
      }
      const restored = await restoreStash(root);
      if (restored.conflictPaths.length > 0) {
        return {
          branch: resolved.localName,
          createdTracking: resolved.createdTracking,
          ...(resolved.createdTracking && resolved.remoteShort
            ? { upstream: resolved.remoteShort }
            : {}),
          stashConflictPaths: restored.conflictPaths,
        };
      }
      return {
        branch: resolved.localName,
        createdTracking: resolved.createdTracking,
        ...(resolved.createdTracking && resolved.remoteShort
          ? { upstream: resolved.remoteShort }
          : {}),
        ...(restored.error ? { warning: restored.error } : {}),
      };
    }
  }

  try {
    await runSwitch(root, resolved);
  } catch (error) {
    if (error instanceof BranchCheckoutError && error.code === 'CONFLICT') {
      let conflictPaths = error.conflictPaths;
      if (conflictPaths.length === 0) {
        try {
          const status = await readWorktreeStatus(root);
          conflictPaths = status.files.map((file) => file.path);
        } catch {
          conflictPaths = [];
        }
      }
      throw new BranchCheckoutError('CONFLICT', error.message, { conflictPaths });
    }
    throw error;
  }
  return {
    branch: resolved.localName,
    createdTracking: resolved.createdTracking,
    ...(resolved.createdTracking && resolved.remoteShort
      ? { upstream: resolved.remoteShort }
      : {}),
  };
}

/**
 * Merge `ref` into the current branch with `git merge --no-edit`.
 * Returns the conflict paths when the merge stopped with conflicts instead of
 * throwing, so the caller can open the conflict dialog.
 */
export async function mergeBranch(
  root: string,
  ref: string,
  branchLabel: string,
): Promise<BranchMergeResult> {
  const inspection = await inspectRepo(root);
  if (inspection.operation.kind !== 'none' || inspection.conflicts.length > 0) {
    throw new BranchMergeError('BLOCKED', 'A Git operation is already in progress.', {
      operationKind: inspection.operation.kind === 'none' ? 'generic' : inspection.operation.kind,
    });
  }
  const headResult = await runGitBuffer(root, ['symbolic-ref', '--short', '-q', 'HEAD'], {
    allowFailure: true,
  });
  const currentBranch = headResult.code === 0 ? headResult.stdout.toString('utf8').trim() : '';
  if (!currentBranch) {
    throw new BranchMergeError('DETACHED', 'HEAD is detached.');
  }
  if (!ref || !(await refExists(root, ref))) {
    throw new BranchMergeError('NOT_FOUND', `Branch '${branchLabel}' not found.`);
  }
  const beforeResult = await runGitBuffer(root, ['rev-parse', '--verify', '-q', 'HEAD'], {
    allowFailure: true,
  });
  const beforeHash =
    beforeResult.code === 0 ? beforeResult.stdout.toString('utf8').trim() : '';
  const result = await runGitBuffer(root, ['merge', '--no-edit', ref], { allowFailure: true });
  if (result.code === 0) {
    const afterResult = await runGitBuffer(root, ['rev-parse', '--verify', '-q', 'HEAD'], {
      allowFailure: true,
    });
    const afterHash =
      afterResult.code === 0 ? afterResult.stdout.toString('utf8').trim() : '';
    return {
      branch: branchLabel,
      alreadyUpToDate: Boolean(beforeHash) && beforeHash === afterHash,
      conflicts: [],
    };
  }
  const conflicts = await readConflictPaths(root);
  if (conflicts.length > 0) {
    return { branch: branchLabel, alreadyUpToDate: false, conflicts };
  }
  const message =
    (result.stderr || result.stdout.toString('utf8')).trim() ||
    `git merge exited with code ${result.code}`;
  throw new BranchMergeError('FAILED', message);
}

/**
 * Create a new branch at the current HEAD and switch to it with
 * `git switch --create <name>`.
 */
export async function createBranch(root: string, name: string): Promise<BranchCreateResult> {
  const branch = name.trim();
  if (!isValidBranchName(branch)) {
    throw new BranchCreateError('INVALID', 'Invalid branch name.');
  }
  const check = await runGitBuffer(root, ['check-ref-format', '--branch', branch], {
    allowFailure: true,
  });
  if (check.code !== 0 || check.stdout.toString('utf8').trim() !== branch) {
    throw new BranchCreateError('INVALID', 'Invalid branch name.');
  }
  const inspection = await inspectRepo(root);
  if (inspection.operation.kind !== 'none' || inspection.conflicts.length > 0) {
    throw new BranchCreateError('BLOCKED', 'A Git operation is already in progress.', {
      operationKind: inspection.operation.kind === 'none' ? 'generic' : inspection.operation.kind,
    });
  }
  if (await refExists(root, `refs/heads/${branch}`)) {
    throw new BranchCreateError('EXISTS', `Branch '${branch}' already exists.`);
  }
  const result = await runGitBuffer(root, ['switch', '--create', branch], { allowFailure: true });
  if (result.code !== 0) {
    const message =
      (result.stderr || result.stdout.toString('utf8')).trim() ||
      `git switch exited with code ${result.code}`;
    if (/already exists/i.test(message)) {
      throw new BranchCreateError('EXISTS', `Branch '${branch}' already exists.`);
    }
    throw new BranchCreateError('FAILED', message);
  }
  return { branch };
}

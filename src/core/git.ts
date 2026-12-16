import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type {
  BlameInfo,
  FileStatusKind,
  OperationInfo,
  OperationKind,
  RevisionInfo,
  SideName,
} from '../shared/protocol';
import {
  decodeText,
  defaultMeta,
  parseMetaOnly,
  serializeText,
  type ParsedText,
  type TextMeta,
} from './text';

export class GitError extends Error {
  readonly args: string[];
  readonly exitCode: number | null;
  readonly stderr: string;
  readonly stdout: string;

  constructor(message: string, args: string[], exitCode: number | null, stderr: string, stdout: string) {
    super(message);
    this.name = 'GitError';
    this.args = args;
    this.exitCode = exitCode;
    this.stderr = stderr;
    this.stdout = stdout;
  }
}

export interface GitRunOptions {
  input?: string | Buffer;
  env?: Record<string, string>;
  allowFailure?: boolean;
  /** Kill the git process after this many milliseconds. */
  timeoutMs?: number;
}

export interface GitRunResult {
  stdout: Buffer;
  stderr: string;
  code: number | null;
}

const GIT_BASE_ENV: Record<string, string> = {
  LC_ALL: 'C',
  GIT_TERMINAL_PROMPT: '0',
  // Read-only queries such as `git status` must not take the index lock;
  // background refreshes would otherwise race with commit/pull/push.
  GIT_OPTIONAL_LOCKS: '0',
};

/** Run a git command without a shell. Resolves even on failure when `allowFailure` is set. */
export function runGitBuffer(
  cwd: string,
  args: string[],
  options: GitRunOptions = {},
): Promise<GitRunResult> {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn('git', args, {
        cwd,
        env: { ...process.env, ...GIT_BASE_ENV, ...options.env },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (error) {
      reject(
        new GitError(
          `Failed to start git: ${(error as Error).message}`,
          args,
          null,
          '',
          '',
        ),
      );
      return;
    }

    let timer: NodeJS.Timeout | undefined;
    let timedOut = false;

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    child.stdin.on('error', () => {
      // The process may be killed (timeout) before stdin is fully written.
    });
    child.stdout.on('data', (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk));
    child.on('error', (error) => {
      if (timer) clearTimeout(timer);
      reject(new GitError(`Failed to run git: ${error.message}`, args, null, '', ''));
    });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      const stdout = Buffer.concat(stdoutChunks);
      const stderr = Buffer.concat(stderrChunks).toString('utf8').trim();
      if (timedOut) {
        const seconds = Math.max(1, Math.round((options.timeoutMs ?? 0) / 1000));
        const message = `git ${args[0] ?? ''} timed out after ${seconds}s`;
        if (options.allowFailure) {
          resolve({ stdout, stderr: stderr || message, code: null });
          return;
        }
        reject(new GitError(message, args, null, stderr, stdout.toString('utf8').trim()));
        return;
      }
      if (code !== 0 && !options.allowFailure) {
        const stdoutText = stdout.toString('utf8').trim();
        const message = stderr || stdoutText || `git ${args.join(' ')} exited with code ${code}`;
        reject(new GitError(message, args, code, stderr, stdoutText));
        return;
      }
      resolve({ stdout, stderr, code });
    });

    if (options.timeoutMs && options.timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
      }, options.timeoutMs);
    }

    if (options.input !== undefined) {
      child.stdin.end(options.input);
    } else {
      child.stdin.end();
    }
  });
}

export async function runGitText(
  cwd: string,
  args: string[],
  options: GitRunOptions = {},
): Promise<string> {
  const result = await runGitBuffer(cwd, args, options);
  return result.stdout.toString('utf8');
}

async function tryGitText(cwd: string, args: string[]): Promise<string | null> {
  try {
    return (await runGitText(cwd, args)).trim();
  } catch {
    return null;
  }
}

/** Resolve the repository root for a directory, or null when it is not inside a Git work tree. */
export async function findRepoRoot(cwd: string): Promise<string | null> {
  const result = await runGitBuffer(cwd, ['rev-parse', '--show-toplevel'], {
    allowFailure: true,
  }).catch(() => null);
  if (!result || result.code !== 0) {
    return null;
  }
  const root = result.stdout.toString('utf8').trim();
  if (!root) {
    return null;
  }
  try {
    return await fs.realpath(root);
  } catch {
    return root;
  }
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

async function readFileIfExists(target: string): Promise<string | null> {
  try {
    return await fs.readFile(target, 'utf8');
  } catch {
    return null;
  }
}

async function isDirectory(target: string): Promise<boolean> {
  try {
    return (await fs.stat(target)).isDirectory();
  } catch {
    return false;
  }
}

export interface RawStageEntry {
  mode: string;
  hash: string;
  stage: 1 | 2 | 3;
}

export interface ConflictStages {
  path: string;
  stages: Partial<Record<1 | 2 | 3, RawStageEntry>>;
  /** Porcelain v2 XY code, e.g. "UU", when available. */
  xy?: string;
}

export interface MappedStages {
  base?: RawStageEntry;
  left?: RawStageEntry;
  right?: RawStageEntry;
}

export interface SideRefs {
  left?: string;
  right?: string;
}

export interface GitRemote {
  name: string;
  url: string;
  pushUrl?: string;
}

export interface RepoInspection {
  root: string;
  gitDir: string;
  operation: OperationInfo;
  conflicts: ConflictStages[];
  sideRefs: SideRefs;
  remotes: GitRemote[];
  signature: string;
}

/** Git remote ordering used by the IDE dialogs: origin first, then alphabetical. */
export function compareRemoteNames(a: string, b: string): number {
  if (a === b) {
    return 0;
  }
  if (a === 'origin') {
    return -1;
  }
  if (b === 'origin') {
    return 1;
  }
  return a < b ? -1 : 1;
}

export function sortRemotes<T extends { name: string }>(remotes: readonly T[]): T[] {
  return [...remotes].sort((a, b) => compareRemoteNames(a.name, b.name));
}

/** Read configured remotes (fetch URL and optional push URL) from git config. */
export async function readRemotes(root: string): Promise<GitRemote[]> {
  const result = await runGitBuffer(root, ['config', '--null', '--get-regexp', '^remote\\.'], {
    allowFailure: true,
  });
  const text = result.stdout.toString('utf8');
  const byName = new Map<string, GitRemote>();
  for (const record of text.split('\0')) {
    if (!record) {
      continue;
    }
    const newline = record.indexOf('\n');
    if (newline < 0) {
      continue;
    }
    const key = record.slice(0, newline);
    const value = record.slice(newline + 1);
    const match = /^remote\.(.+)\.(url|pushurl|fetch)$/i.exec(key);
    if (!match) {
      continue;
    }
    const name = match[1];
    const kind = match[2].toLowerCase();
    let remote = byName.get(name);
    if (!remote) {
      remote = { name, url: '' };
      byName.set(name, remote);
    }
    if (kind === 'url' && !remote.url) {
      remote.url = value;
    } else if (kind === 'pushurl' && remote.pushUrl === undefined) {
      remote.pushUrl = value;
    }
  }
  return sortRemotes([...byName.values()].filter((remote) => remote.url !== ''));
}

export interface ParsedPorcelainV2 {
  branchHead: string;
  branchOid: string;
  unmerged: Map<string, string>;
}

export function parsePorcelainV2(output: string): ParsedPorcelainV2 {
  const result: ParsedPorcelainV2 = {
    branchHead: '',
    branchOid: '',
    unmerged: new Map(),
  };
  if (!output) {
    return result;
  }
  for (const record of output.split('\0')) {
    if (!record) {
      continue;
    }
    if (record.startsWith('# branch.head ')) {
      result.branchHead = record.slice('# branch.head '.length);
    } else if (record.startsWith('# branch.oid ')) {
      result.branchOid = record.slice('# branch.oid '.length);
    } else if (record.startsWith('u ')) {
      const parts = record.split(' ');
      // u <xy> <sub> <m1> <m2> <m3> <mW> <h1> <h2> <h3> <path>
      if (parts.length >= 11) {
        const xy = parts[1];
        const filePath = parts.slice(10).join(' ');
        result.unmerged.set(filePath, xy);
      }
    }
  }
  return result;
}

export function parseLsFilesUnmerged(output: string): ConflictStages[] {
  const byPath = new Map<string, ConflictStages>();
  for (const record of output.split('\0')) {
    if (!record) {
      continue;
    }
    const match = /^(\d+) ([0-9a-f]+) ([123])\t([\s\S]+)$/.exec(record);
    if (!match) {
      continue;
    }
    const [, mode, hash, stageText, filePath] = match;
    let entry = byPath.get(filePath);
    if (!entry) {
      entry = { path: filePath, stages: {} };
      byPath.set(filePath, entry);
    }
    const stage = Number(stageText) as 1 | 2 | 3;
    entry.stages[stage] = { mode, hash, stage };
  }
  return [...byPath.values()];
}

/** Map git index stages to semantic sides (left = Yours, right = Theirs). */
export function mapStagesForKind(
  kind: OperationKind,
  stages: Partial<Record<1 | 2 | 3, RawStageEntry>>,
): MappedStages {
  const base = stages[1];
  if (kind === 'rebase') {
    // During rebase git's stage 2 is the upstream ("onto") side, while stage 3
    // is the commit being replayed. JetBrains shows the local branch on the left.
    return { base, left: stages[3], right: stages[2] };
  }
  return { base, left: stages[2], right: stages[3] };
}

export function extractMergeSource(message: string | null | undefined): string | null {
  if (!message) {
    return null;
  }
  const firstLine = message.split(/\r?\n/, 1)[0]?.trim() ?? '';
  if (!firstLine.startsWith('Merge ')) {
    return null;
  }
  const patterns: RegExp[] = [
    /^Merge (?:remote-tracking )?branch ['"]([^'"]+)['"]/,
    /^Merge (?:remote-tracking )?branches .*?['"]([^'"]+)['"]/,
    /^Merge tag ['"]([^'"]+)['"]/,
    /^Merge commit ['"]([0-9a-fA-F]{6,})['"]/,
    /^Merge .*?['"]([^'"]+)['"]/,
    /^Merge (?:remote-tracking )?branch (\S+)/,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(firstLine);
    if (match) {
      return pattern.source.includes('[0-9a-fA-F]{6,}') ? match[1].slice(0, 7) : match[1];
    }
  }
  return null;
}

function stripBranchRef(value: string | null): string | null {
  if (!value) {
    return null;
  }
  const trimmed = value.trim();
  if (trimmed.startsWith('refs/heads/')) {
    return trimmed.slice('refs/heads/'.length);
  }
  return trimmed || null;
}

async function describeRevisionName(root: string, hash: string | null): Promise<string> {
  if (!hash) {
    return 'HEAD';
  }
  for (const pattern of ['refs/heads/*', 'refs/remotes/*', 'refs/tags/*']) {
    const result = await tryGitText(root, [
      'name-rev',
      '--name-only',
      '--refs',
      pattern,
      hash,
    ]);
    if (result && result !== 'undefined') {
      return result.replace(/^remotes\//, '').replace(/^refs\/heads\//, '');
    }
  }
  return hash.slice(0, 7);
}

async function getHeadBranchFromRef(root: string): Promise<string> {
  const result = await tryGitText(root, ['symbolic-ref', '--short', '-q', 'HEAD']);
  return result ?? '';
}

/** Inspect the repository: current operation, conflicted paths and labels. */
export async function inspectRepo(root: string): Promise<RepoInspection> {
  const gitDirRaw = (await runGitText(root, ['rev-parse', '--absolute-git-dir'])).trim();
  let gitDir = gitDirRaw;
  try {
    gitDir = await fs.realpath(gitDirRaw);
  } catch {
    // keep the raw path
  }

  const [porcelainRaw, lsFilesRaw, indexStat, remotes] = await Promise.all([
    runGitText(root, ['status', '--porcelain=v2', '-z', '--branch', '--untracked-files=no']),
    runGitText(root, ['ls-files', '-u', '-z']),
    fs.stat(path.join(gitDir, 'index')).catch(() => null),
    readRemotes(root),
  ]);

  const porcelain = parsePorcelainV2(porcelainRaw);
  const conflicts = parseLsFilesUnmerged(lsFilesRaw);
  for (const conflict of conflicts) {
    conflict.xy = porcelain.unmerged.get(conflict.path);
  }
  conflicts.sort((a, b) => a.path.localeCompare(b.path));

  const currentBranchRaw = porcelain.branchHead;
  const currentBranch =
    currentBranchRaw && currentBranchRaw !== '(detached)' ? currentBranchRaw : '';

  const [
    rebaseMergeDir,
    rebaseApplyDir,
    mergeHeadRaw,
    cherryPickHeadRaw,
    revertHeadRaw,
  ] = await Promise.all([
    isDirectory(path.join(gitDir, 'rebase-merge')),
    isDirectory(path.join(gitDir, 'rebase-apply')),
    readFileIfExists(path.join(gitDir, 'MERGE_HEAD')),
    readFileIfExists(path.join(gitDir, 'CHERRY_PICK_HEAD')),
    readFileIfExists(path.join(gitDir, 'REVERT_HEAD')),
  ]);
  const mergeHead = mergeHeadRaw?.trim() || null;
  const cherryPickHead = cherryPickHeadRaw?.trim() || null;
  const revertHead = revertHeadRaw?.trim() || null;
  const mergeMessage = await readFileIfExists(path.join(gitDir, 'MERGE_MSG'));

  let kind: OperationKind = 'none';
  let rebaseDir: string | null = null;
  let amDir: string | null = null;
  if (rebaseMergeDir) {
    kind = 'rebase';
    rebaseDir = path.join(gitDir, 'rebase-merge');
  } else if (rebaseApplyDir) {
    const applyDir = path.join(gitDir, 'rebase-apply');
    const [hasRebasing, hasApplying] = await Promise.all([
      pathExists(path.join(applyDir, 'rebasing')),
      pathExists(path.join(applyDir, 'applying')),
    ]);
    if (hasApplying && !hasRebasing) {
      kind = 'am';
      amDir = applyDir;
    } else {
      kind = 'rebase';
      rebaseDir = applyDir;
    }
  } else if (mergeHead) {
    kind = 'merge';
  } else if (cherryPickHead) {
    kind = 'cherryPick';
  } else if (revertHead) {
    kind = 'revert';
  } else if (conflicts.length > 0) {
    kind = 'generic';
  }

  const sideRefs: SideRefs = {};
  let signatureParts: string[] = [kind];
  let operation: OperationInfo;

  if (kind === 'merge') {
    const ours = currentBranch || (await getHeadBranchFromRef(root)) || 'HEAD';
    let theirs = extractMergeSource(mergeMessage);
    if (!theirs) {
      theirs = await describeRevisionName(root, mergeHead);
    }
    operation = {
      kind,
      summary: { type: 'merge', theirs, ours },
      leftLabel: ours,
      rightLabel: theirs,
      currentBranch: ours,
      canAbort: true,
    };
    sideRefs.left = 'HEAD';
    sideRefs.right = mergeHead ?? undefined;
    signatureParts.push(mergeHead ?? '', theirs, ours);
  } else if (kind === 'rebase' && rebaseDir) {
    const headName = stripBranchRef(await readFileIfExists(path.join(rebaseDir, 'head-name')));
    const branch = headName || currentBranch || 'HEAD';
    const ontoHash = (await readFileIfExists(path.join(rebaseDir, 'onto')))?.trim() || null;
    const stoppedSha =
      (await readFileIfExists(path.join(rebaseDir, 'stopped-sha')))?.trim() ||
      (await readFileIfExists(path.join(gitDir, 'REBASE_HEAD')))?.trim() ||
      (await tryGitText(root, ['rev-parse', '--verify', '-q', 'REBASE_HEAD'])) ||
      null;
    const ontoLabel = await describeRevisionName(root, ontoHash);
    operation = {
      kind,
      summary: { type: 'rebase', branch, onto: ontoLabel },
      leftLabel: branch,
      rightLabel: ontoLabel,
      currentBranch: branch,
      canAbort: true,
    };
    sideRefs.left = stoppedSha ?? undefined;
    sideRefs.right = ontoHash ?? undefined;
    signatureParts.push(headName ?? '', ontoHash ?? '', stoppedSha ?? '');
  } else if (kind === 'cherryPick' && cherryPickHead) {
    const branch = currentBranch || 'HEAD';
    const short = cherryPickHead.slice(0, 7);
    operation = {
      kind,
      summary: { type: 'cherryPick', commit: short, branch },
      leftLabel: branch,
      rightLabel: short,
      currentBranch: branch,
      canAbort: true,
    };
    sideRefs.left = 'HEAD';
    sideRefs.right = cherryPickHead;
    signatureParts.push(cherryPickHead);
  } else if (kind === 'revert' && revertHead) {
    const branch = currentBranch || 'HEAD';
    const short = revertHead.slice(0, 7);
    operation = {
      kind,
      summary: { type: 'revert', commit: short, branch },
      leftLabel: branch,
      rightLabel: short,
      currentBranch: branch,
      canAbort: true,
    };
    sideRefs.left = 'HEAD';
    sideRefs.right = 'HEAD';
    signatureParts.push(revertHead);
  } else if (kind === 'am' && amDir) {
    const headName = stripBranchRef(await readFileIfExists(path.join(amDir, 'head-name')));
    const branch = headName || currentBranch || 'HEAD';
    const original = (await readFileIfExists(path.join(amDir, 'original-commit')))?.trim() || '';
    const patch = original ? original.slice(0, 7) : 'patch';
    operation = {
      kind,
      summary: { type: 'am', patch, branch },
      leftLabel: branch,
      rightLabel: patch,
      currentBranch: branch,
      canAbort: true,
    };
    sideRefs.left = 'HEAD';
    sideRefs.right = undefined;
    signatureParts.push(original);
  } else if (kind === 'generic') {
    const branch = currentBranch || (await getHeadBranchFromRef(root)) || 'HEAD';
    const incoming = extractMergeSource(mergeMessage) ?? 'theirs';
    operation = {
      kind: 'generic',
      summary: { type: 'generic', branch },
      leftLabel: branch,
      rightLabel: incoming,
      currentBranch: branch,
      canAbort: false,
    };
    sideRefs.left = 'HEAD';
    sideRefs.right = undefined;
  } else {
    const branch = currentBranch || (await getHeadBranchFromRef(root)) || 'HEAD';
    operation = {
      kind: 'none',
      summary: { type: 'none' },
      leftLabel: branch,
      rightLabel: '',
      currentBranch: branch,
      canAbort: false,
    };
    sideRefs.left = 'HEAD';
  }

  signatureParts.push(
    String(indexStat ? Math.round(indexStat.mtimeMs) : 0),
    ...conflicts.map((c) => c.path),
  );

  return {
    root,
    gitDir,
    operation,
    conflicts,
    sideRefs,
    remotes,
    signature: signatureParts.join('|'),
  };
}

// ---------------------------------------------------------------------------
// Conflict content reading
// ---------------------------------------------------------------------------

export interface SideBlob {
  entry: RawStageEntry;
  buffer: Buffer;
  text?: string;
  meta?: TextMeta;
}

export interface MergeInputs {
  conflict: ConflictStages;
  mapped: MappedStages;
  binary: boolean;
  leftStatus: FileStatusKind;
  rightStatus: FileStatusKind;
  baseBuffer?: Buffer;
  leftBuffer?: Buffer;
  rightBuffer?: Buffer;
  baseLines: string[];
  leftLines: string[];
  rightLines: string[];
  baseMeta?: TextMeta;
  leftMeta?: TextMeta;
  rightMeta?: TextMeta;
  resultMeta: TextMeta;
}

export async function readBlob(root: string, hash: string): Promise<Buffer> {
  const result = await runGitBuffer(root, ['cat-file', 'blob', hash]);
  return result.stdout;
}

export function isBinaryBuffer(buffer: Buffer): boolean {
  const length = Math.min(buffer.length, 8000);
  for (let i = 0; i < length; i += 1) {
    if (buffer[i] === 0) {
      return true;
    }
  }
  return false;
}

export function statusForSide(entry: RawStageEntry | undefined, base: RawStageEntry | undefined): FileStatusKind {
  if (!entry) {
    return 'deleted';
  }
  if (!base) {
    return 'added';
  }
  return 'modified';
}

export async function loadMergeInputs(
  root: string,
  inspection: RepoInspection,
  conflict: ConflictStages,
): Promise<MergeInputs> {
  const mapped = mapStagesForKind(inspection.operation.kind, conflict.stages);
  const [baseBuffer, leftBuffer, rightBuffer] = await Promise.all([
    mapped.base ? readBlob(root, mapped.base.hash) : Promise.resolve(undefined),
    mapped.left ? readBlob(root, mapped.left.hash) : Promise.resolve(undefined),
    mapped.right ? readBlob(root, mapped.right.hash) : Promise.resolve(undefined),
  ]);
  const present = [baseBuffer, leftBuffer, rightBuffer].filter((b): b is Buffer => b !== undefined);
  const binary = present.some((buffer) => isBinaryBuffer(buffer));

  const leftStatus = statusForSide(mapped.left, mapped.base);
  const rightStatus = statusForSide(mapped.right, mapped.base);

  if (binary) {
    const baseMeta = baseBuffer ? parseMetaOnly(baseBuffer) : undefined;
    const leftMeta = leftBuffer ? parseMetaOnly(leftBuffer) : undefined;
    const rightMeta = rightBuffer ? parseMetaOnly(rightBuffer) : undefined;
    return {
      conflict,
      mapped,
      binary: true,
      leftStatus,
      rightStatus,
      baseBuffer,
      leftBuffer,
      rightBuffer,
      baseLines: [],
      leftLines: [],
      rightLines: [],
      baseMeta,
      leftMeta,
      rightMeta,
      resultMeta: leftMeta ?? rightMeta ?? baseMeta ?? defaultMeta(),
    };
  }

  const baseParsed = baseBuffer ? decodeText(baseBuffer) : null;
  const leftParsed = leftBuffer ? decodeText(leftBuffer) : null;
  const rightParsed = rightBuffer ? decodeText(rightBuffer) : null;
  const resultMeta = leftParsed?.meta ?? rightParsed?.meta ?? baseParsed?.meta ?? defaultMeta();
  return {
    conflict,
    mapped,
    binary: false,
    leftStatus,
    rightStatus,
    baseBuffer,
    leftBuffer,
    rightBuffer,
    baseLines: baseParsed?.lines ?? [],
    leftLines: leftParsed?.lines ?? [],
    rightLines: rightParsed?.lines ?? [],
    baseMeta: baseParsed?.meta,
    leftMeta: leftParsed?.meta,
    rightMeta: rightParsed?.meta,
    resultMeta,
  };
}

export { decodeText, serializeText };
export type { ParsedText, TextMeta };

// ---------------------------------------------------------------------------
// Writing / staging resolutions
// ---------------------------------------------------------------------------

export function absolutePathFor(root: string, relPath: string): string {
  return path.join(root, ...relPath.split('/'));
}

async function writeWorkingFile(
  root: string,
  relPath: string,
  data: Buffer | string,
  mode?: string,
): Promise<void> {
  const abs = absolutePathFor(root, relPath);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  if (typeof data === 'string') {
    await fs.writeFile(abs, data, 'utf8');
  } else {
    await fs.writeFile(abs, data);
  }
  if (mode === '100755') {
    await fs.chmod(abs, 0o755).catch(() => undefined);
  }
}

export async function stagePath(root: string, relPath: string): Promise<void> {
  await runGitText(root, ['add', '--', relPath]);
}

export async function stageDeletion(root: string, relPath: string): Promise<void> {
  const abs = absolutePathFor(root, relPath);
  await fs.rm(abs, { force: true });
  await runGitText(root, ['rm', '-f', '--ignore-unmatch', '--', relPath]);
}

export async function writeResultText(
  root: string,
  relPath: string,
  lines: readonly string[],
  meta: TextMeta,
  mode?: string,
): Promise<void> {
  const text = serializeText(lines, meta);
  await writeWorkingFile(root, relPath, text, mode);
}

/** Write and stage the lines of a manual merge. */
export async function applyTextResolution(
  root: string,
  relPath: string,
  lines: readonly string[],
  meta: TextMeta,
  options: { deleteFile?: boolean; mode?: string } = {},
): Promise<void> {
  if (options.deleteFile) {
    await stageDeletion(root, relPath);
    return;
  }
  await writeResultText(root, relPath, lines, meta, options.mode);
  await stagePath(root, relPath);
}

/** Accept an entire side of a conflict file, including deletion resolutions. */
export async function acceptWholeSide(
  root: string,
  inspection: RepoInspection,
  conflict: ConflictStages,
  side: SideName,
): Promise<{ deleted: boolean }> {
  const mapped = mapStagesForKind(inspection.operation.kind, conflict.stages);
  const entry = side === 'left' ? mapped.left : mapped.right;
  if (!entry) {
    await stageDeletion(root, conflict.path);
    return { deleted: true };
  }
  const buffer = await readBlob(root, entry.hash);
  await writeWorkingFile(root, conflict.path, buffer, entry.mode);
  await stagePath(root, conflict.path);
  return { deleted: false };
}

/** Write result text to the working tree without staging it (Save and Close). */
export async function saveWorkingResult(
  root: string,
  relPath: string,
  lines: readonly string[],
  meta: TextMeta,
  mode?: string,
): Promise<void> {
  await writeResultText(root, relPath, lines, meta, mode);
}

/**
 * Restore the unmerged index entries of a previously resolved file and rebuild
 * a conflict-marked working copy.
 */
export async function revertConflictResolution(
  root: string,
  relPath: string,
  stages: Partial<Record<1 | 2 | 3, RawStageEntry>>,
): Promise<void> {
  // Drop a staged stage-0 entry (and any unmerged entries) without touching the worktree.
  await runGitBuffer(root, ['rm', '--cached', '-q', '-f', '--ignore-unmatch', '--', relPath], {
    allowFailure: true,
  });
  const lines: string[] = [];
  for (const stage of [1, 2, 3] as const) {
    const entry = stages[stage];
    if (entry) {
      lines.push(`${entry.mode} ${entry.hash} ${stage}\t${relPath}`);
    }
  }
  if (lines.length === 0) {
    throw new Error(`No original stages recorded for ${relPath}`);
  }
  await runGitBuffer(root, ['update-index', '--index-info'], {
    input: `${lines.join('\n')}\n`,
  });
  await runGitBuffer(root, ['checkout', '--conflict=merge', '--', relPath], {
    allowFailure: true,
  });
}

const EDITOR_ENV = { GIT_EDITOR: 'true', GIT_SEQUENCE_EDITOR: 'true' };

export async function continueOperation(root: string, kind: OperationKind): Promise<string> {
  switch (kind) {
    case 'merge':
      return runGitText(root, ['commit', '--no-edit'], { env: EDITOR_ENV });
    case 'rebase':
      return runGitText(root, ['-c', 'core.editor=true', 'rebase', '--continue'], { env: EDITOR_ENV });
    case 'cherryPick':
      return runGitText(root, ['-c', 'core.editor=true', 'cherry-pick', '--continue'], { env: EDITOR_ENV });
    case 'revert':
      return runGitText(root, ['-c', 'core.editor=true', 'revert', '--continue'], { env: EDITOR_ENV });
    case 'am':
      return runGitText(root, ['-c', 'core.editor=true', 'am', '--continue'], { env: EDITOR_ENV });
    default:
      return '';
  }
}

export async function abortOperation(root: string, kind: OperationKind): Promise<void> {
  switch (kind) {
    case 'merge':
      await runGitText(root, ['merge', '--abort']);
      return;
    case 'rebase':
      await runGitText(root, ['rebase', '--abort']);
      return;
    case 'cherryPick':
      await runGitText(root, ['cherry-pick', '--abort']);
      return;
    case 'revert':
      await runGitText(root, ['revert', '--abort']);
      return;
    case 'am':
      await runGitText(root, ['am', '--abort']);
      return;
    default:
      throw new Error('No abortable operation is in progress.');
  }
}

/** Resolve the unmerged index stage entry count and contents for a path. */
export async function getConflictInputsByPath(
  root: string,
  relPath: string,
): Promise<{ inspection: RepoInspection; inputs: MergeInputs } | null> {
  const inspection = await inspectRepo(root);
  const conflict = inspection.conflicts.find((c) => c.path === relPath);
  if (!conflict) {
    return null;
  }
  const inputs = await loadMergeInputs(root, inspection, conflict);
  return { inspection, inputs };
}

export async function getRevisionInfo(
  root: string,
  label: string,
  ref: string | undefined,
): Promise<RevisionInfo> {
  if (!ref) {
    return { label };
  }
  const result = await runGitBuffer(
    root,
    ['log', '-1', '--format=%H%x1f%h%x1f%an%x1f%aI%x1f%s', ref, '--'],
    { allowFailure: true },
  );
  if (result.code !== 0) {
    return { label, ref };
  }
  const [hash, short, author, date, subject] = result.stdout
    .toString('utf8')
    .trim()
    .split('\x1f');
  if (!hash) {
    return { label, ref };
  }
  return { label, ref, commit: short || hash.slice(0, 7), author, date, subject };
}

export async function getBlameInfo(
  root: string,
  ref: string | undefined,
  relPath: string,
  line: number,
): Promise<BlameInfo | null> {
  if (!ref || line < 1) {
    return null;
  }
  const output = await runGitText(root, [
    'blame',
    '-L',
    `${line},${line}`,
    '--porcelain',
    ref,
    '--',
    relPath,
  ]);
  const lines = output.split('\n');
  const header = /^([0-9a-f]{40,64}) \d+ \d+(?: \d+)?$/.exec(lines[0] ?? '');
  if (!header) {
    return null;
  }
  const commit = header[1];
  let author = '';
  let authorTime = 0;
  let summary = '';
  for (let i = 1; i < lines.length; i += 1) {
    const current = lines[i];
    if (current.startsWith('\t')) {
      break;
    }
    if (current.startsWith('author ')) {
      author = current.slice('author '.length);
    } else if (current.startsWith('author-time ')) {
      authorTime = Number(current.slice('author-time '.length)) || 0;
    } else if (current.startsWith('summary ')) {
      summary = current.slice('summary '.length);
    }
  }
  return {
    line,
    commit: commit.slice(0, 7),
    author,
    date: authorTime ? new Date(authorTime * 1000).toISOString() : '',
    subject: summary,
  };
}

export function conflictSummaryStages(stages: Partial<Record<1 | 2 | 3, RawStageEntry>>): RawStageEntry[] {
  return [stages[1], stages[2], stages[3]].filter((entry): entry is RawStageEntry => Boolean(entry));
}

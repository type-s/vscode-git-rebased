import { runGitBuffer, runGitText } from './git';

export type WorktreeChangeStatus =
  | 'modified'
  | 'added'
  | 'deleted'
  | 'renamed'
  | 'conflicted'
  | 'untracked';

export interface WorktreeFile {
  path: string;
  origPath?: string;
  status: WorktreeChangeStatus;
  indexStatus: string;
  workStatus: string;
  staged: boolean;
  hasUnstaged: boolean;
}

export interface LastCommitInfo {
  hash: string;
  shortHash: string;
  subject: string;
  message: string;
  author: string;
  date: string;
}

export interface WorktreeStatus {
  branch: string;
  detached: boolean;
  hasHead: boolean;
  upstream?: string;
  ahead: number;
  behind: number;
  files: WorktreeFile[];
  lastCommit?: LastCommitInfo;
}

export interface ParsedPorcelainStatus {
  branchOid: string;
  branchHead: string;
  detached: boolean;
  hasHead: boolean;
  upstream?: string;
  ahead: number;
  behind: number;
  files: WorktreeFile[];
}

function classifyFile(xy: string): { status: WorktreeChangeStatus; staged: boolean; hasUnstaged: boolean } {
  const x = xy[0] ?? '.';
  const y = xy[1] ?? '.';
  let status: WorktreeChangeStatus;
  if (x === 'D' || y === 'D') {
    status = 'deleted';
  } else if (x === 'R' || y === 'R' || x === 'C') {
    status = 'renamed';
  } else if (x === 'A') {
    status = 'added';
  } else {
    status = 'modified';
  }
  return { status, staged: x !== '.', hasUnstaged: y !== '.' };
}

/** Parse `git status --porcelain=v2 -z --branch --untracked-files=all` output. */
export function parsePorcelainV2Status(output: string): ParsedPorcelainStatus {
  const tokens = output.split('\0');
  let branchOid = '';
  let branchHead = '';
  let upstream: string | undefined;
  let ahead = 0;
  let behind = 0;
  const files: WorktreeFile[] = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const record = tokens[i];
    if (!record) {
      continue;
    }
    if (record.startsWith('# branch.oid ')) {
      branchOid = record.slice('# branch.oid '.length);
    } else if (record.startsWith('# branch.head ')) {
      branchHead = record.slice('# branch.head '.length);
    } else if (record.startsWith('# branch.upstream ')) {
      upstream = record.slice('# branch.upstream '.length);
    } else if (record.startsWith('# branch.ab ')) {
      const match = /^# branch\.ab \+(\d+) -(\d+)/.exec(record);
      if (match) {
        ahead = Number(match[1]) || 0;
        behind = Number(match[2]) || 0;
      }
    } else if (record.startsWith('1 ')) {
      const parts = record.split(' ');
      const xy = parts[1] ?? '..';
      const filePath = parts.slice(8).join(' ');
      const { status, staged, hasUnstaged } = classifyFile(xy);
      files.push({
        path: filePath,
        status,
        indexStatus: xy[0] ?? '.',
        workStatus: xy[1] ?? '.',
        staged,
        hasUnstaged,
      });
    } else if (record.startsWith('2 ')) {
      const parts = record.split(' ');
      const xy = parts[1] ?? '..';
      const filePath = parts.slice(9).join(' ');
      const origPath = i + 1 < tokens.length ? tokens[i + 1] : undefined;
      if (origPath !== undefined) {
        i += 1;
      }
      const { status, staged, hasUnstaged } = classifyFile(xy);
      files.push({
        path: filePath,
        ...(origPath ? { origPath } : {}),
        status,
        indexStatus: xy[0] ?? '.',
        workStatus: xy[1] ?? '.',
        staged,
        hasUnstaged,
      });
    } else if (record.startsWith('u ')) {
      const parts = record.split(' ');
      const xy = parts[1] ?? 'UU';
      const filePath = parts.slice(10).join(' ');
      files.push({
        path: filePath,
        status: 'conflicted',
        indexStatus: xy[0] ?? 'U',
        workStatus: xy[1] ?? 'U',
        staged: false,
        hasUnstaged: false,
      });
    } else if (record.startsWith('? ')) {
      files.push({
        path: record.slice(2),
        status: 'untracked',
        indexStatus: '?',
        workStatus: '?',
        staged: false,
        hasUnstaged: true,
      });
    }
  }

  const detached = branchHead === '(detached)';
  const hasHead = branchOid !== '' && branchOid !== '(initial)';
  const head = branchHead && !detached ? branchHead : 'HEAD';

  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  return {
    branchOid,
    branchHead: head,
    detached,
    hasHead,
    ...(upstream ? { upstream } : {}),
    ahead,
    behind,
    files,
  };
}

export async function readLastCommit(root: string): Promise<LastCommitInfo | undefined> {
  const result = await runGitBuffer(
    root,
    ['log', '-1', '--format=%H%x1f%h%x1f%an%x1f%aI%x1f%s%x1f%B'],
    { allowFailure: true },
  );
  if (result.code !== 0) {
    return undefined;
  }
  const output = result.stdout.toString('utf8');
  const parts = output.split('\x1f');
  if (parts.length < 6) {
    return undefined;
  }
  const [hash, shortHash, author, date, subject, ...rest] = parts;
  const message = rest.join('\x1f').replace(/\n+$/, '');
  return {
    hash,
    shortHash,
    author,
    date,
    subject,
    message: message || subject,
  };
}

/** Read branch tracking info, changed files (including untracked) and the last commit. */
export async function readWorktreeStatus(root: string): Promise<WorktreeStatus> {
  const raw = await runGitText(root, [
    'status',
    '--porcelain=v2',
    '-z',
    '--branch',
    '--untracked-files=all',
  ]);
  const parsed = parsePorcelainV2Status(raw);
  const lastCommit = parsed.hasHead ? await readLastCommit(root) : undefined;
  return {
    branch: parsed.branchHead,
    detached: parsed.detached,
    hasHead: parsed.hasHead,
    ...(parsed.upstream ? { upstream: parsed.upstream } : {}),
    ahead: parsed.ahead,
    behind: parsed.behind,
    files: parsed.files,
    ...(lastCommit ? { lastCommit } : {}),
  };
}

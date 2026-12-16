import { afterEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readRemotes, runGitBuffer, runGitText } from '../src/core/git';
import { readWorktreeStatus, parsePorcelainV2Status, readLastCommit } from '../src/core/worktree';
import {
  OperationError,
  commitChanges,
  fetchAllRemotes,
  pullChanges,
  pushChanges,
  rollbackPaths,
} from '../src/core/operations';

const tempDirs: string[] = [];

async function tempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return fs.realpath(dir);
}

async function initRepo(): Promise<string> {
  const root = await tempDir('git-rebased-ops-');
  await runGitText(root, ['init', '-q', '-b', 'main']);
  await runGitText(root, ['config', 'user.email', 'test@example.com']);
  await runGitText(root, ['config', 'user.name', 'Test User']);
  await runGitText(root, ['config', 'commit.gpgsign', 'false']);
  return root;
}

async function write(root: string, rel: string, content: string): Promise<void> {
  const abs = path.join(root, rel);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, content);
}

async function commitAll(root: string, message: string): Promise<void> {
  await runGitText(root, ['add', '-A']);
  await runGitText(root, ['commit', '-qm', message]);
}

async function initBare(): Promise<string> {
  const dir = await tempDir('git-rebased-bare-');
  await runGitText(dir, ['init', '--bare', '-q']);
  return dir;
}

async function cloneBare(bare: string, name = 'clone'): Promise<string> {
  const parent = await tempDir('git-rebased-clone-');
  const dir = path.join(parent, name);
  await runGitText(parent, ['clone', '-q', bare, dir]);
  await runGitText(dir, ['config', 'user.email', 'other@example.com']);
  await runGitText(dir, ['config', 'user.name', 'Other User']);
  await runGitText(dir, ['config', 'commit.gpgsign', 'false']);
  return fs.realpath(dir);
}

afterEach(async () => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('porcelain v2 status parsing', () => {
  it('parses branch tracking, ordinary, rename, unmerged and untracked records', () => {
    const raw = [
      '# branch.oid abcdef123456',
      '# branch.head feature/x',
      '# branch.upstream origin/feature/x',
      '# branch.ab +2 -3',
      '1 .M N... 100644 100644 100644 h1 h2 dir/modified file.txt',
      '1 A. N... 000000 100644 100644 h0 h3 added.txt',
      '2 R. N... 100644 100644 100644 h1 h4 R100 new name.txt',
      'old name.txt',
      'u UU N... 100644 100644 100644 100644 a b c conflict.txt',
      '? untracked file.txt',
      '',
    ].join('\0');
    const parsed = parsePorcelainV2Status(raw);
    expect(parsed.branchHead).toBe('feature/x');
    expect(parsed.upstream).toBe('origin/feature/x');
    expect(parsed.ahead).toBe(2);
    expect(parsed.behind).toBe(3);
    expect(parsed.hasHead).toBe(true);
    expect(parsed.detached).toBe(false);
    expect(parsed.files).toEqual([
      {
        path: 'added.txt',
        status: 'added',
        indexStatus: 'A',
        workStatus: '.',
        staged: true,
        hasUnstaged: false,
      },
      {
        path: 'conflict.txt',
        status: 'conflicted',
        indexStatus: 'U',
        workStatus: 'U',
        staged: false,
        hasUnstaged: false,
      },
      {
        path: 'dir/modified file.txt',
        status: 'modified',
        indexStatus: '.',
        workStatus: 'M',
        staged: false,
        hasUnstaged: true,
      },
      {
        path: 'new name.txt',
        origPath: 'old name.txt',
        status: 'renamed',
        indexStatus: 'R',
        workStatus: '.',
        staged: true,
        hasUnstaged: false,
      },
      {
        path: 'untracked file.txt',
        status: 'untracked',
        indexStatus: '?',
        workStatus: '?',
        staged: false,
        hasUnstaged: true,
      },
    ]);
  });

  it('detects unborn and detached branches', () => {
    const unborn = parsePorcelainV2Status('# branch.oid (initial)\0# branch.head main\0');
    expect(unborn.hasHead).toBe(false);
    expect(unborn.branchHead).toBe('main');
    expect(unborn.ahead).toBe(0);

    const detached = parsePorcelainV2Status('# branch.oid abc\0# branch.head (detached)\0');
    expect(detached.detached).toBe(true);
    expect(detached.branchHead).toBe('HEAD');
    expect(detached.upstream).toBeUndefined();
  });
});

describe('readWorktreeStatus', () => {
  it('reports an unborn repository and a clean repository', async () => {
    const repo = await initRepo();
    let status = await readWorktreeStatus(repo);
    expect(status.hasHead).toBe(false);
    expect(status.branch).toBe('main');
    expect(status.files).toEqual([]);
    expect(status.lastCommit).toBeUndefined();

    await write(repo, 'a.txt', 'a\n');
    await commitAll(repo, 'initial commit');
    status = await readWorktreeStatus(repo);
    expect(status.hasHead).toBe(true);
    expect(status.files).toEqual([]);
    expect(status.lastCommit?.subject).toBe('initial commit');
    expect(status.lastCommit?.message).toBe('initial commit');
  });

  it('reports modified, staged, deleted, renamed, untracked and untracked files', async () => {
    const repo = await initRepo();
    await write(repo, 'a.txt', 'a\n');
    await write(repo, 'b.txt', 'b\n');
    await write(repo, 'd.txt', 'd\n');
    await write(repo, 'e.txt', 'e\n');
    await commitAll(repo, 'base');

    await write(repo, 'a.txt', 'a changed\n');
    await write(repo, 'b.txt', 'b staged\n');
    await runGitText(repo, ['add', 'b.txt']);
    await fs.rm(path.join(repo, 'd.txt'));
    await runGitText(repo, ['mv', 'e.txt', 'e-renamed.txt']);
    await write(repo, 'u.txt', 'untracked\n');
    await write(repo, 'nested/deep.txt', 'deep\n');

    const status = await readWorktreeStatus(repo);
    const byPath = new Map(status.files.map((f) => [f.path, f]));
    expect(byPath.get('a.txt')).toMatchObject({ status: 'modified', staged: false, hasUnstaged: true });
    expect(byPath.get('b.txt')).toMatchObject({ status: 'modified', staged: true, hasUnstaged: false });
    expect(byPath.get('d.txt')).toMatchObject({ status: 'deleted', staged: false, hasUnstaged: true });
    expect(byPath.get('e-renamed.txt')).toMatchObject({
      status: 'renamed',
      origPath: 'e.txt',
      staged: true,
    });
    expect(byPath.get('u.txt')).toMatchObject({ status: 'untracked', staged: false });
    expect(byPath.get('nested/deep.txt')).toMatchObject({ status: 'untracked' });
    expect(byPath.has('e.txt')).toBe(false);
  });

  it('tracks upstream ahead/behind counts and detached HEAD', async () => {
    const repo = await initRepo();
    await write(repo, 'a.txt', 'a\n');
    await commitAll(repo, 'base');
    const bare = await initBare();
    await runGitText(repo, ['remote', 'add', 'origin', bare]);
    await runGitText(repo, ['push', '-q', '-u', 'origin', 'main']);

    let status = await readWorktreeStatus(repo);
    expect(status.upstream).toBe('origin/main');
    expect(status.ahead).toBe(0);
    expect(status.behind).toBe(0);

    // Remote moves ahead.
    const other = await cloneBare(bare);
    await write(other, 'remote.txt', 'remote\n');
    await commitAll(other, 'remote commit');
    await runGitText(other, ['push', '-q', 'origin', 'main']);
    await runGitText(repo, ['fetch', '-q', 'origin']);
    status = await readWorktreeStatus(repo);
    expect(status.behind).toBe(1);
    expect(status.ahead).toBe(0);

    // Local commits move ahead after merging the remote commit.
    await runGitText(repo, ['merge', '-q', '--no-edit', 'origin/main']);
    await write(repo, 'local.txt', 'local\n');
    await commitAll(repo, 'local commit');
    status = await readWorktreeStatus(repo);
    expect(status.ahead).toBe(1);
    expect(status.behind).toBe(0);

    await runGitText(repo, ['checkout', '-q', '--detach', 'HEAD']);
    status = await readWorktreeStatus(repo);
    expect(status.detached).toBe(true);
    expect(status.branch).toBe('HEAD');
    expect(status.upstream).toBeUndefined();
  });

  it('returns undefined from readLastCommit when there is no commit', async () => {
    const repo = await initRepo();
    expect(await readLastCommit(repo)).toBeUndefined();
  });
});

describe('commitChanges', () => {
  it('creates an initial commit with selected files and validates inputs', async () => {
    const repo = await initRepo();
    await write(repo, 'a.txt', 'a\n');
    await write(repo, 'b.txt', 'b\n');

    await expect(commitChanges(repo, { message: '   ', paths: ['a.txt'] })).rejects.toMatchObject({
      code: 'EMPTY_MESSAGE',
    });
    await expect(commitChanges(repo, { message: 'msg', paths: [] })).rejects.toMatchObject({
      code: 'NO_CHANGES',
    });

    const result = await commitChanges(repo, { message: 'first commit', paths: ['a.txt'] });
    expect(result.subject).toBe('first commit');
    expect(result.shortHash.length).toBeGreaterThan(0);
    expect(result.hash.length).toBe(40);
    expect((await runGitText(repo, ['log', '-1', '--pretty=%s'])).trim()).toBe('first commit');
    expect((await runGitText(repo, ['ls-files'])).trim()).toBe('a.txt');

    const status = await readWorktreeStatus(repo);
    expect(status.files).toEqual([
      expect.objectContaining({ path: 'b.txt', status: 'untracked' }),
    ]);
  });

  it('commits selected files while leaving unchecked staged changes uncommitted', async () => {
    const repo = await initRepo();
    await write(repo, 'a.txt', 'a\n');
    await write(repo, 'b.txt', 'b\n');
    await commitAll(repo, 'base');
    await write(repo, 'a.txt', 'a changed\n');
    await write(repo, 'b.txt', 'b staged\n');
    await runGitText(repo, ['add', 'b.txt']);
    await write(repo, 'c.txt', 'c new\n');
    await write(repo, 'u.txt', 'u\n');
    await runGitText(repo, ['add', 'u.txt']);

    const result = await commitChanges(repo, {
      message: 'selective commit',
      paths: ['a.txt', 'c.txt'],
    });
    expect(result.subject).toBe('selective commit');
    const committedFiles = (await runGitText(repo, ['show', '--name-only', '--format=', 'HEAD']))
      .trim()
      .split('\n')
      .sort();
    expect(committedFiles).toEqual(['a.txt', 'c.txt']);
    expect(await fs.readFile(path.join(repo, 'b.txt'), 'utf8')).toBe('b staged\n');
    const status = await readWorktreeStatus(repo);
    const byPath = new Map(status.files.map((f) => [f.path, f]));
    expect(byPath.get('b.txt')).toMatchObject({ status: 'modified', staged: false, hasUnstaged: true });
    // The unchecked staged file is unstaged so it stays out of the commit.
    expect(byPath.get('u.txt')).toMatchObject({ status: 'untracked', staged: false });
    expect(await fs.readFile(path.join(repo, 'u.txt'), 'utf8')).toBe('u\n');
  });

  it('supports amend with and without file changes', async () => {
    const repo = await initRepo();
    await write(repo, 'a.txt', 'a\n');
    await write(repo, 'b.txt', 'b\n');
    await commitAll(repo, 'base');
    await write(repo, 'a.txt', 'a v2\n');
    const amended = await commitChanges(repo, {
      message: 'base amended',
      amend: true,
      paths: ['a.txt'],
    });
    expect((await runGitText(repo, ['rev-list', '--count', 'HEAD'])).trim()).toBe('1');
    expect((await runGitText(repo, ['log', '-1', '--pretty=%s'])).trim()).toBe('base amended');
    expect((await runGitText(repo, ['show', 'HEAD:a.txt'])).trim()).toBe('a v2');

    const messageOnly = await commitChanges(repo, {
      message: 'base amended again',
      amend: true,
      paths: [],
    });
    expect(messageOnly.subject).toBe('base amended again');
    expect((await runGitText(repo, ['rev-list', '--count', 'HEAD'])).trim()).toBe('1');
    expect((await runGitText(repo, ['log', '-1', '--pretty=%s'])).trim()).toBe('base amended again');
  });

  it('commits deletions and renamed files and honours forceAll', async () => {
    const repo = await initRepo();
    await write(repo, 'keep.txt', 'keep\n');
    await write(repo, 'remove.txt', 'remove\n');
    await commitAll(repo, 'base');
    await fs.rm(path.join(repo, 'remove.txt'));
    await runGitText(repo, ['mv', 'keep.txt', 'kept.txt']);
    const result = await commitChanges(repo, {
      message: 'delete and rename',
      forceAll: true,
      paths: [],
    });
    expect(result.subject).toBe('delete and rename');
    const files = (await runGitText(repo, ['show', '--name-status', '--format=', 'HEAD']))
      .trim()
      .split('\n')
      .sort();
    expect(files.some((line) => line.startsWith('D') && line.includes('remove.txt'))).toBe(true);
    expect(files.some((line) => line.startsWith('R') && line.includes('kept.txt'))).toBe(true);
    expect((await readWorktreeStatus(repo)).files).toEqual([]);
  });

  it('rejects committing while conflicts are unresolved', async () => {
    const repo = await initRepo();
    await write(repo, 'f.txt', 'a\nold\nc\n');
    await commitAll(repo, 'base');
    await runGitText(repo, ['checkout', '-qb', 'feature']);
    await write(repo, 'f.txt', 'a\nfeature\nc\n');
    await commitAll(repo, 'feature');
    await runGitText(repo, ['checkout', '-q', 'main']);
    await write(repo, 'f.txt', 'a\nmain\nc\n');
    await commitAll(repo, 'main');
    await runGitBuffer(repo, ['merge', 'feature'], { allowFailure: true });

    await expect(commitChanges(repo, { message: 'try', forceAll: true })).rejects.toMatchObject({
      code: 'UNRESOLVED_CONFLICTS',
    });
  });
});

describe('pushChanges, pullChanges and fetchAllRemotes', () => {
  it('pushes without upstream and sets origin as upstream, then reuses it', async () => {
    const repo = await initRepo();
    await write(repo, 'a.txt', 'a\n');
    await commitAll(repo, 'base');
    const bare = await initBare();
    await runGitText(repo, ['remote', 'add', 'origin', bare]);

    const first = await pushChanges(repo);
    expect(first).toEqual({ pushed: true, branch: 'main', remote: 'origin', setUpstream: true });
    expect((await readWorktreeStatus(repo)).upstream).toBe('origin/main');
    expect((await readWorktreeStatus(repo)).ahead).toBe(0);
    expect((await runGitText(bare, ['rev-parse', 'refs/heads/main'])).trim()).toBe(
      (await runGitText(repo, ['rev-parse', 'HEAD'])).trim(),
    );

    await write(repo, 'a.txt', 'a2\n');
    await commitAll(repo, 'second');
    const second = await pushChanges(repo);
    expect(second).toEqual({ pushed: true, branch: 'main', setUpstream: false });
  });

  it('reports no remote and detached HEAD errors', async () => {
    const noRemote = await initRepo();
    await write(noRemote, 'a.txt', 'a\n');
    await commitAll(noRemote, 'base');
    await expect(pushChanges(noRemote)).rejects.toMatchObject({ code: 'NO_REMOTE' });
    await expect(fetchAllRemotes(noRemote)).rejects.toMatchObject({ code: 'NO_REMOTE' });

    const detached = await initRepo();
    await write(detached, 'a.txt', 'a\n');
    await commitAll(detached, 'base');
    const bare = await initBare();
    await runGitText(detached, ['remote', 'add', 'origin', bare]);
    await runGitText(detached, ['checkout', '-q', '--detach', 'HEAD']);
    await expect(pushChanges(detached)).rejects.toMatchObject({ code: 'DETACHED_HEAD' });
    expect((await readRemotes(detached)).map((r) => r.name)).toEqual(['origin']);
  });

  it('fetches all remotes and pulls (ff-only, merge and rebase)', async () => {
    const repo = await initRepo();
    await write(repo, 'a.txt', 'a\n');
    await commitAll(repo, 'base');
    const bare = await initBare();
    await runGitText(repo, ['remote', 'add', 'origin', bare]);
    await runGitText(repo, ['push', '-q', '-u', 'origin', 'main']);

    const other = await cloneBare(bare);
    await write(other, 'remote.txt', 'remote\n');
    await commitAll(other, 'remote update');
    await runGitText(other, ['push', '-q', 'origin', 'main']);

    await fetchAllRemotes(repo);
    let status = await readWorktreeStatus(repo);
    expect(status.behind).toBe(1);

    await pullChanges(repo, 'ff-only');
    status = await readWorktreeStatus(repo);
    expect(status.behind).toBe(0);
    expect(status.ahead).toBe(0);
    expect(await fs.readFile(path.join(repo, 'remote.txt'), 'utf8')).toBe('remote\n');

    // Diverge: remote gets another commit while local has its own commit.
    await write(other, 'remote2.txt', 'remote2\n');
    await commitAll(other, 'remote update 2');
    await runGitText(other, ['push', '-q', 'origin', 'main']);
    await write(repo, 'local.txt', 'local\n');
    await commitAll(repo, 'local update');
    await fetchAllRemotes(repo);
    status = await readWorktreeStatus(repo);
    expect(status.ahead).toBe(1);
    expect(status.behind).toBe(1);

    await expect(pullChanges(repo, 'ff-only')).rejects.toThrow();
    await pullChanges(repo, 'merge');
    expect((await runGitText(repo, ['log', '-1', '--pretty=%P'])).trim().split(' ')).toHaveLength(2);
    expect(await fs.readFile(path.join(repo, 'remote2.txt'), 'utf8')).toBe('remote2\n');

    // Rebase strategy with a clean fast-forwardable setup.
    const repo2 = await initRepo();
    await write(repo2, 'a.txt', 'a\n');
    await commitAll(repo2, 'base');
    await runGitText(repo2, ['remote', 'add', 'origin', bare]);
    await runGitText(repo2, ['fetch', '-q', 'origin']);
    await runGitText(repo2, ['checkout', '-q', '-b', 'feature', 'origin/main']);
    await runGitText(repo2, ['branch', '--set-upstream-to=origin/main', 'feature']);
    await write(other, 'remote3.txt', 'remote3\n');
    await commitAll(other, 'remote update 3');
    await runGitText(other, ['push', '-q', 'origin', 'main']);
    await write(repo2, 'feature.txt', 'feature\n');
    await commitAll(repo2, 'feature commit');
    await fetchAllRemotes(repo2);
    await pullChanges(repo2, 'rebase');
    expect((await runGitText(repo2, ['log', '-1', '--pretty=%s'])).trim()).toBe('feature commit');
    expect((await runGitText(repo2, ['log', '-1', '--pretty=%P'])).trim()).toBe(
      (await runGitText(repo2, ['rev-parse', 'origin/main'])).trim(),
    );
  });
});

describe('rollbackPaths', () => {
  it('restores tracked files and removes untracked/new files', async () => {
    const repo = await initRepo();
    await write(repo, 'unstaged.txt', 'original unstaged\n');
    await write(repo, 'staged.txt', 'original staged\n');
    await write(repo, 'deleted.txt', 'original deleted\n');
    await write(repo, 'stable.txt', 'stable\n');
    await commitAll(repo, 'base');

    await write(repo, 'unstaged.txt', 'changed\n');
    await write(repo, 'staged.txt', 'changed staged\n');
    await runGitText(repo, ['add', 'staged.txt']);
    await write(repo, 'new-staged.txt', 'new\n');
    await runGitText(repo, ['add', 'new-staged.txt']);
    await write(repo, 'untracked.txt', 'untracked\n');
    await fs.rm(path.join(repo, 'deleted.txt'));

    await rollbackPaths(repo, [
      'unstaged.txt',
      'staged.txt',
      'new-staged.txt',
      'untracked.txt',
      'deleted.txt',
      'not-a-change.txt',
    ]);

    expect(await fs.readFile(path.join(repo, 'unstaged.txt'), 'utf8')).toBe('original unstaged\n');
    expect(await fs.readFile(path.join(repo, 'staged.txt'), 'utf8')).toBe('original staged\n');
    expect(await fs.readFile(path.join(repo, 'deleted.txt'), 'utf8')).toBe('original deleted\n');
    await expect(fs.access(path.join(repo, 'new-staged.txt'))).rejects.toThrow();
    await expect(fs.access(path.join(repo, 'untracked.txt'))).rejects.toThrow();
    expect((await readWorktreeStatus(repo)).files).toEqual([]);
  });

  it('rolls back a staged rename', async () => {
    const repo = await initRepo();
    await write(repo, 'old.txt', 'content\n');
    await commitAll(repo, 'base');
    await runGitText(repo, ['mv', 'old.txt', 'new.txt']);
    await rollbackPaths(repo, ['new.txt']);
    expect(await fs.readFile(path.join(repo, 'old.txt'), 'utf8')).toBe('content\n');
    await expect(fs.access(path.join(repo, 'new.txt'))).rejects.toThrow();
    expect((await readWorktreeStatus(repo)).files).toEqual([]);
  });

  it('refuses to roll back conflicted files', async () => {
    const repo = await initRepo();
    await write(repo, 'f.txt', 'a\nold\nc\n');
    await commitAll(repo, 'base');
    await runGitText(repo, ['checkout', '-qb', 'feature']);
    await write(repo, 'f.txt', 'a\nfeature\nc\n');
    await commitAll(repo, 'feature');
    await runGitText(repo, ['checkout', '-q', 'main']);
    await write(repo, 'f.txt', 'a\nmain\nc\n');
    await commitAll(repo, 'main');
    await runGitBuffer(repo, ['merge', 'feature'], { allowFailure: true });
    await expect(rollbackPaths(repo, ['f.txt'])).rejects.toBeInstanceOf(OperationError);
    await expect(rollbackPaths(repo, ['f.txt'])).rejects.toMatchObject({
      code: 'UNRESOLVED_CONFLICTS',
    });
  });
});

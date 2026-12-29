import { afterEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inspectRepo, runGitBuffer, runGitText } from '../src/core/git';
import {
  BranchCheckoutError,
  BranchCreateError,
  BranchMergeError,
  checkoutBranch,
  createBranch,
  isValidBranchName,
  mergeBranch,
  parseCheckoutConflictPaths,
  parseLocalBranchRefs,
  parseRemoteBranchRefs,
  readBranches,
} from '../src/core/branches';

const tempDirs: string[] = [];

async function tempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return fs.realpath(dir);
}

async function initRepo(): Promise<string> {
  const root = await tempDir('git-rebased-branches-');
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

async function currentBranch(root: string): Promise<string> {
  return (await runGitText(root, ['symbolic-ref', '--short', 'HEAD'])).trim();
}

afterEach(async () => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('branch ref parsing', () => {
  it('parses local branches with upstream tracking and sorts the current branch first', () => {
    const lines = [
      [' ', 'alpha', '', '', 'abc1234', 'first', '2026-01-01T00:00:00+00:00'].join('\0'),
      ['*', 'main', 'origin/main', 'ahead 2, behind 1', 'def5678', 'second', '2026-01-02T00:00:00+00:00'].join('\0'),
      [' ', 'old', 'origin/old', 'gone', '1111111', 'old', '2025-12-31T00:00:00+00:00'].join('\0'),
    ].join('\n');
    const local = parseLocalBranchRefs(lines);
    expect(local.map((branch) => branch.name)).toEqual(['main', 'alpha', 'old']);
    expect(local[0]).toMatchObject({
      current: true,
      upstream: 'origin/main',
      ahead: 2,
      behind: 1,
      gone: false,
      shortHash: 'def5678',
      subject: 'second',
    });
    expect(local[2]).toMatchObject({ upstream: 'origin/old', ahead: 0, behind: 0, gone: true });
    expect(local[1].upstream).toBeUndefined();
  });

  it('parses remote branches, skips symbolic refs and flags current upstream/local matches', () => {
    const lines = [
      ['refs/remotes/origin/HEAD', 'refs/remotes/origin/main', 'abc1234', 'head', '2026-01-01T00:00:00+00:00'].join('\0'),
      ['refs/remotes/origin/main', '', 'abc1234', 'main', '2026-01-01T00:00:00+00:00'].join('\0'),
      ['refs/remotes/origin/feature/x', '', 'def5678', 'feature', '2026-01-02T00:00:00+00:00'].join('\0'),
      ['refs/remotes/upstream/main', '', '9999999', 'upstream', '2026-01-03T00:00:00+00:00'].join('\0'),
    ].join('\n');
    const remote = parseRemoteBranchRefs(
      lines,
      [{ name: 'upstream' }, { name: 'origin' }],
      new Set(['main', 'local-only']),
      'origin/main',
    );
    expect(remote.map((branch) => branch.displayName)).toEqual([
      'origin/feature/x',
      'origin/main',
      'upstream/main',
    ]);
    expect(remote.find((branch) => branch.displayName === 'origin/main')).toMatchObject({
      remote: 'origin',
      branch: 'main',
      currentUpstream: true,
      localExists: true,
    });
    expect(remote.find((branch) => branch.displayName === 'origin/feature/x')).toMatchObject({
      currentUpstream: false,
      localExists: false,
    });
  });

  it('extracts overwritten paths from checkout errors', () => {
    expect(
      parseCheckoutConflictPaths(
        [
          'error: Your local changes to the following files would be overwritten by checkout:',
          '\tsrc/app.ts',
          '\tdocs/readme.md',
          'Please commit your changes or stash them before you switch branches.',
          'Aborting',
        ].join('\n'),
      ),
    ).toEqual(['src/app.ts', 'docs/readme.md']);
    expect(
      parseCheckoutConflictPaths(
        'error: The following untracked working tree files would be overwritten by checkout:\n\tnew.txt\nPlease move or remove them.',
      ),
    ).toEqual(['new.txt']);
    expect(parseCheckoutConflictPaths('fatal: not a git repository')).toEqual([]);
  });
});

describe('branch repository queries and checkout', () => {
  it('reads local and remote branches with tracking state', async () => {
    const root = await initRepo();
    await write(root, 'file.txt', 'one\n');
    await commitAll(root, 'base');
    const head = (await runGitText(root, ['rev-parse', 'HEAD'])).trim();
    await runGitText(root, ['branch', 'feature']);
    await runGitText(root, ['remote', 'add', 'origin', 'https://example.com/repo.git']);
    await runGitText(root, ['update-ref', 'refs/remotes/origin/main', head]);
    await runGitText(root, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main']);
    await runGitText(root, ['branch', '--set-upstream-to=origin/main', 'main']);

    const data = await readBranches(root);
    expect(data.detached).toBe(false);
    expect(data.currentBranch).toBe('main');
    expect(data.local.map((branch) => branch.name)).toEqual(['main', 'feature']);
    expect(data.local[0]).toMatchObject({
      current: true,
      upstream: 'origin/main',
      ahead: 0,
      behind: 0,
    });
    expect(data.remote.map((branch) => branch.displayName)).toEqual(['origin/main']);
    expect(data.remote[0]).toMatchObject({
      currentUpstream: true,
      localExists: true,
    });
  });

  it('checks out local branches and creates tracking branches from remote ones', async () => {
    const root = await initRepo();
    await write(root, 'file.txt', 'one\n');
    await commitAll(root, 'base');
    const head = (await runGitText(root, ['rev-parse', 'HEAD'])).trim();
    await runGitText(root, ['branch', 'feature']);
    await runGitText(root, ['remote', 'add', 'origin', 'https://example.com/repo.git']);
    await runGitText(root, ['update-ref', 'refs/remotes/origin/remote-feature', head]);

    const local = await checkoutBranch(root, { kind: 'local', name: 'feature' });
    expect(local).toMatchObject({ branch: 'feature', createdTracking: false });
    expect(await currentBranch(root)).toBe('feature');

    const remote = await checkoutBranch(root, {
      kind: 'remote',
      remote: 'origin',
      branch: 'remote-feature',
    });
    expect(remote).toMatchObject({
      branch: 'remote-feature',
      createdTracking: true,
      upstream: 'origin/remote-feature',
    });
    expect(await currentBranch(root)).toBe('remote-feature');
    expect(
      (await runGitText(root, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'])).trim(),
    ).toBe('origin/remote-feature');

    const again = await checkoutBranch(root, {
      kind: 'remote',
      remote: 'origin',
      branch: 'remote-feature',
    });
    expect(again).toMatchObject({ branch: 'remote-feature', createdTracking: false });
  });

  it('reports checkout conflicts and supports force checkout', async () => {
    const root = await initRepo();
    await write(root, 'shared.txt', 'base\n');
    await write(root, 'other.txt', 'other\n');
    await commitAll(root, 'base');
    await runGitText(root, ['branch', 'target']);
    await write(root, 'shared.txt', 'main\n');
    await commitAll(root, 'main change');
    await write(root, 'shared.txt', 'dirty\n');
    await write(root, 'untracked.txt', 'untracked\n');

    await expect(
      checkoutBranch(root, { kind: 'local', name: 'target' }, 'direct'),
    ).rejects.toMatchObject({
      code: 'CONFLICT',
      conflictPaths: ['shared.txt'],
    });
    expect(await currentBranch(root)).toBe('main');

    const forced = await checkoutBranch(root, { kind: 'local', name: 'target' }, 'force');
    expect(forced).toMatchObject({ branch: 'target' });
    expect(await currentBranch(root)).toBe('target');
    expect(await fs.readFile(path.join(root, 'shared.txt'), 'utf8')).toBe('base\n');
    await expect(fs.access(path.join(root, 'untracked.txt'))).rejects.toThrow();
  });

  it('smart checkout stashes and restores non-conflicting local changes', async () => {
    const root = await initRepo();
    await write(root, 'shared.txt', 'a\nb\nc\n');
    await commitAll(root, 'base');
    await runGitText(root, ['branch', 'target']);
    await write(root, 'shared.txt', 'A\nb\nc\n');
    await commitAll(root, 'main change');
    await write(root, 'shared.txt', 'A\nb\nC\n');

    const result = await checkoutBranch(root, { kind: 'local', name: 'target' }, 'smart');
    expect(result).toMatchObject({ branch: 'target' });
    expect(result.stashConflictPaths).toBeUndefined();
    expect(await currentBranch(root)).toBe('target');
    expect(await fs.readFile(path.join(root, 'shared.txt'), 'utf8')).toBe('a\nb\nC\n');
  });

  it('smart checkout reports conflicts produced while restoring stashed changes', async () => {
    const root = await initRepo();
    await write(root, 'shared.txt', 'base\n');
    await commitAll(root, 'base');
    await runGitText(root, ['branch', 'target']);
    await write(root, 'shared.txt', 'main\n');
    await commitAll(root, 'main change');
    await write(root, 'shared.txt', 'dirty\n');

    const result = await checkoutBranch(root, { kind: 'local', name: 'target' }, 'smart');
    expect(result.branch).toBe('target');
    expect(result.stashConflictPaths).toEqual(['shared.txt']);
    expect(await currentBranch(root)).toBe('target');
    expect(await fs.readFile(path.join(root, 'shared.txt'), 'utf8')).toContain('<<<<<<<');
  });

  it('blocks branch checkout while a Git operation is in progress', async () => {
    const root = await initRepo();
    await write(root, 'shared.txt', 'base\n');
    await commitAll(root, 'base');
    await runGitText(root, ['checkout', '-qb', 'feature']);
    await write(root, 'shared.txt', 'feature\n');
    await commitAll(root, 'feature change');
    await runGitText(root, ['checkout', '-q', 'main']);
    await write(root, 'shared.txt', 'main\n');
    await commitAll(root, 'main change');
    await runGitText(root, ['branch', 'other']);
    const merge = await runGitBuffer(root, ['merge', 'feature'], { allowFailure: true });
    expect(merge.code).not.toBe(0);

    await expect(
      checkoutBranch(root, { kind: 'local', name: 'other' }),
    ).rejects.toBeInstanceOf(BranchCheckoutError);
    await expect(
      checkoutBranch(root, { kind: 'local', name: 'other' }),
    ).rejects.toMatchObject({ code: 'BLOCKED', operationKind: 'merge' });
  });

  it('merges a branch into the current branch and detects up-to-date results', async () => {
    const root = await initRepo();
    await write(root, 'base.txt', 'base\n');
    await commitAll(root, 'base');
    await runGitText(root, ['checkout', '-qb', 'feature']);
    await write(root, 'feature.txt', 'feature\n');
    await commitAll(root, 'feature work');
    await runGitText(root, ['checkout', '-q', 'main']);
    await write(root, 'main.txt', 'main\n');
    await commitAll(root, 'main work');

    const result = await mergeBranch(root, 'refs/heads/feature', 'feature');
    expect(result).toEqual({ branch: 'feature', alreadyUpToDate: false, conflicts: [] });
    expect(await fs.readFile(path.join(root, 'feature.txt'), 'utf8')).toBe('feature\n');
    const parents = (await runGitText(root, ['rev-list', '--parents', '-n', '1', 'HEAD']))
      .trim()
      .split(' ');
    expect(parents).toHaveLength(3);

    const again = await mergeBranch(root, 'refs/heads/feature', 'feature');
    expect(again).toEqual({ branch: 'feature', alreadyUpToDate: true, conflicts: [] });
  });

  it('returns conflict paths when merging conflicting branches', async () => {
    const root = await initRepo();
    await write(root, 'shared.txt', 'base\n');
    await commitAll(root, 'base');
    await runGitText(root, ['checkout', '-qb', 'feature']);
    await write(root, 'shared.txt', 'feature\n');
    await commitAll(root, 'feature change');
    await runGitText(root, ['checkout', '-q', 'main']);
    await write(root, 'shared.txt', 'main\n');
    await commitAll(root, 'main change');

    const result = await mergeBranch(root, 'refs/heads/feature', 'feature');
    expect(result).toEqual({
      branch: 'feature',
      alreadyUpToDate: false,
      conflicts: ['shared.txt'],
    });
    const inspection = await inspectRepo(root);
    expect(inspection.operation.kind).toBe('merge');
    expect(inspection.conflicts.map((conflict) => conflict.path)).toEqual(['shared.txt']);
    await runGitText(root, ['merge', '--abort']);
    expect((await inspectRepo(root)).operation.kind).toBe('none');
  });

  it('blocks merging during operations and rejects detached or missing targets', async () => {
    const root = await initRepo();
    await write(root, 'shared.txt', 'base\n');
    await commitAll(root, 'base');
    await runGitText(root, ['checkout', '-qb', 'feature']);
    await write(root, 'shared.txt', 'feature\n');
    await commitAll(root, 'feature change');
    await runGitText(root, ['checkout', '-q', 'main']);
    await write(root, 'shared.txt', 'main\n');
    await commitAll(root, 'main change');
    await runGitText(root, ['branch', 'other']);

    expect((await mergeBranch(root, 'refs/heads/feature', 'feature')).conflicts).toEqual([
      'shared.txt',
    ]);
    await expect(
      mergeBranch(root, 'refs/heads/other', 'other'),
    ).rejects.toMatchObject({ code: 'BLOCKED', operationKind: 'merge' });
    await runGitText(root, ['merge', '--abort']);

    await runGitText(root, ['checkout', '-q', '--detach']);
    await expect(
      mergeBranch(root, 'refs/heads/feature', 'feature'),
    ).rejects.toMatchObject({ code: 'DETACHED' });

    await runGitText(root, ['checkout', '-q', 'main']);
    await expect(mergeBranch(root, 'refs/heads/missing', 'missing')).rejects.toBeInstanceOf(
      BranchMergeError,
    );
    await expect(
      mergeBranch(root, 'refs/heads/missing', 'missing'),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('branch creation', () => {
  it('validates branch names with Git reference rules', () => {
    for (const valid of [
      'feature',
      'feature/new-branch',
      'release-1.2_3',
      'foo./bar',
      'a@b',
    ]) {
      expect(isValidBranchName(valid), valid).toBe(true);
    }
    for (const invalid of [
      '',
      '   ',
      'HEAD',
      '@',
      '-leading-dash',
      '/leading-slash',
      'trailing-slash/',
      'trailing-dot.',
      'a..b',
      'a//b',
      'a@{b',
      'has space',
      'tab\tname',
      'tilde~1',
      'caret^',
      'colon:name',
      'question?',
      'star*',
      'bracket[',
      'back\\slash',
      '.hidden',
      'dir/.hidden',
      'foo.lock',
      'dir/bar.lock',
    ]) {
      expect(isValidBranchName(invalid), invalid).toBe(false);
    }
  });

  it('creates a branch from HEAD, switches to it, and supports detached HEAD', async () => {
    const root = await initRepo();
    await write(root, 'file.txt', 'one\n');
    await commitAll(root, 'base');
    const base = (await runGitText(root, ['rev-parse', 'HEAD'])).trim();

    await expect(createBranch(root, 'feature/new')).resolves.toEqual({ branch: 'feature/new' });
    expect(await currentBranch(root)).toBe('feature/new');
    expect((await runGitText(root, ['rev-parse', 'HEAD'])).trim()).toBe(base);
    const data = await readBranches(root);
    expect(data.local.find((branch) => branch.current)?.name).toBe('feature/new');
    expect(data.local.some((branch) => branch.name === 'main')).toBe(true);

    await runGitText(root, ['checkout', '-q', '--detach']);
    await expect(createBranch(root, 'from-detached')).resolves.toEqual({
      branch: 'from-detached',
    });
    expect(await currentBranch(root)).toBe('from-detached');
  });

  it('rejects invalid names, existing branches, and creation during operations', async () => {
    const root = await initRepo();
    await write(root, 'shared.txt', 'base\n');
    await commitAll(root, 'base');
    await runGitText(root, ['branch', 'existing']);

    await expect(createBranch(root, 'bad..name')).rejects.toMatchObject({ code: 'INVALID' });
    await expect(createBranch(root, '   ')).rejects.toMatchObject({ code: 'INVALID' });
    await expect(createBranch(root, 'existing')).rejects.toBeInstanceOf(BranchCreateError);
    await expect(createBranch(root, 'existing')).rejects.toMatchObject({ code: 'EXISTS' });
    expect(await currentBranch(root)).toBe('main');

    await runGitText(root, ['checkout', '-qb', 'feature']);
    await write(root, 'shared.txt', 'feature\n');
    await commitAll(root, 'feature change');
    await runGitText(root, ['checkout', '-q', 'main']);
    await write(root, 'shared.txt', 'main\n');
    await commitAll(root, 'main change');
    await runGitBuffer(root, ['merge', '--no-edit', 'feature'], { allowFailure: true });
    expect((await inspectRepo(root)).operation.kind).toBe('merge');
    await expect(createBranch(root, 'blocked-branch')).rejects.toMatchObject({
      code: 'BLOCKED',
      operationKind: 'merge',
    });
    await runGitText(root, ['merge', '--abort']);
    expect(await currentBranch(root)).toBe('main');
  });
});

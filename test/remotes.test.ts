import { afterEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  inspectRepo,
  readRemotes,
  runGitBuffer,
  runGitText,
  sortRemotes,
} from '../src/core/git';
import {
  addRemote,
  checkRemoteUrl,
  fetchRemote,
  removeRemote,
  renameRemote,
  setRemoteUrl,
} from '../src/core/remotes';
import { isValidRemoteName } from '../src/shared/remoteRules';

const tempDirs: string[] = [];

async function tempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return fs.realpath(dir);
}

async function initRepo(dir?: string): Promise<string> {
  const root = dir ?? (await tempDir('git-rebased-remotes-'));
  await runGitText(root, ['init', '-q', '-b', 'main']);
  await runGitText(root, ['config', 'user.email', 'test@example.com']);
  await runGitText(root, ['config', 'user.name', 'Test User']);
  await runGitText(root, ['config', 'commit.gpgsign', 'false']);
  return root;
}

async function commitFile(root: string, rel: string, content: string, message: string): Promise<void> {
  await fs.writeFile(path.join(root, rel), content);
  await runGitText(root, ['add', '-A']);
  await runGitText(root, ['commit', '-qm', message]);
}

async function initBare(prefix: string): Promise<string> {
  const dir = await tempDir(prefix);
  await runGitText(dir, ['init', '--bare', '-q']);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('readRemotes and remote sorting', () => {
  it('returns an empty list for a repository without remotes', async () => {
    const repo = await initRepo();
    expect(await readRemotes(repo)).toEqual([]);
    const inspection = await inspectRepo(repo);
    expect(inspection.remotes).toEqual([]);
  });

  it('parses fetch URLs, push URLs and dotted names, sorting origin first', async () => {
    const repo = await initRepo();
    await runGitText(repo, ['remote', 'add', 'zeta', 'https://example.com/zeta.git']);
    await runGitText(repo, ['remote', 'add', 'origin', 'https://example.com/origin.git']);
    await runGitText(repo, ['remote', 'add', 'my.remote', 'https://example.com/dotted.git']);
    await runGitText(repo, ['remote', 'add', 'upstream', 'git@github.com:org/repo.git']);
    await runGitText(repo, ['config', 'remote.upstream.pushurl', 'ssh://push.example.com/up.git']);

    const remotes = await readRemotes(repo);
    expect(remotes).toEqual([
      { name: 'origin', url: 'https://example.com/origin.git' },
      { name: 'my.remote', url: 'https://example.com/dotted.git' },
      { name: 'upstream', url: 'git@github.com:org/repo.git', pushUrl: 'ssh://push.example.com/up.git' },
      { name: 'zeta', url: 'https://example.com/zeta.git' },
    ]);
    const inspection = await inspectRepo(repo);
    expect(inspection.remotes).toEqual(remotes);
  });

  it('sorts origin first and then lexicographically without mutating the input', () => {
    const input = [{ name: 'b' }, { name: 'origin' }, { name: 'a' }, { name: 'Origin2' }];
    const sorted = sortRemotes(input);
    expect(sorted.map((r) => r.name)).toEqual(['origin', 'Origin2', 'a', 'b']);
    expect(input.map((r) => r.name)).toEqual(['b', 'origin', 'a', 'Origin2']);
  });
});

describe('isValidRemoteName', () => {
  it('accepts typical and dotted remote names', () => {
    for (const name of ['origin', 'upstream', 'my.remote', 'feature/x', 'foo-bar', 'UPPER', 'a_b', 'fork-1']) {
      expect(isValidRemoteName(name), name).toBe(true);
    }
  });

  it('rejects empty, malformed and option-like names', () => {
    const invalid = [
      '',
      '-origin',
      '@',
      'bad name',
      'tab\tname',
      'a..b',
      '/leading',
      'trailing/',
      'trailing.',
      'a.lock',
      'a/.hidden',
      'a//b',
      'a\\b',
      'a~b',
      'a^b',
      'a:b',
      'a?b',
      'a*b',
      'a[b',
      'a@{b',
      'a/b.lock',
    ];
    for (const name of invalid) {
      expect(isValidRemoteName(name), JSON.stringify(name)).toBe(false);
    }
  });
});

describe('remote CRUD and URL check', () => {
  it('adds, renames, changes URL and removes remotes using real repositories', async () => {
    const repo = await initRepo();
    await addRemote(repo, 'origin', 'https://example.com/origin.git');
    expect((await readRemotes(repo)).map((r) => r.name)).toEqual(['origin']);

    await expect(addRemote(repo, 'origin', 'https://example.com/other.git')).rejects.toThrow(
      /already exists/,
    );

    await addRemote(repo, 'upstream', 'https://example.com/upstream.git');
    await renameRemote(repo, 'upstream', 'mirror');
    expect((await readRemotes(repo)).map((r) => r.name)).toEqual(['origin', 'mirror']);

    await setRemoteUrl(repo, 'mirror', 'https://example.com/mirror.git');
    expect((await readRemotes(repo)).find((r) => r.name === 'mirror')?.url).toBe(
      'https://example.com/mirror.git',
    );

    await removeRemote(repo, 'mirror');
    expect((await readRemotes(repo)).map((r) => r.name)).toEqual(['origin']);

    await expect(removeRemote(repo, 'missing')).rejects.toThrow();
  });

  it('checks URL accessibility with git ls-remote', async () => {
    const repo = await initRepo();
    const bare = await initBare('git-rebased-bare-');
    expect(await checkRemoteUrl(repo, bare)).toEqual({ ok: true });

    const bad = await checkRemoteUrl(repo, path.join(bare, 'does-not-exist.git'));
    expect(bad.ok).toBe(false);
    expect(bad.error).toMatch(/does not appear to be a git repository/);

    const optionLike = await checkRemoteUrl(repo, '--upload-pack=evil');
    expect(optionLike.ok).toBe(false);
    expect(optionLike.error).toMatch(/Invalid remote URL/);
  });

  it('supports remote names with slashes without option injection', async () => {
    const repo = await initRepo();
    await addRemote(repo, 'feature/x', 'https://example.com/x.git');
    expect((await readRemotes(repo)).map((r) => r.name)).toEqual(['feature/x']);
    await setRemoteUrl(repo, 'feature/x', 'https://example.com/y.git');
    expect((await readRemotes(repo))[0].url).toBe('https://example.com/y.git');
    await removeRemote(repo, 'feature/x');
    expect(await readRemotes(repo)).toEqual([]);
  });
});

describe('fetchRemote', () => {
  it('fetches branches into the remote-tracking refs of the selected remote', async () => {
    const repo = await initRepo();
    await commitFile(repo, 'README.md', 'initial\n', 'init');
    const bare = await initBare('git-rebased-origin-');
    await addRemote(repo, 'origin', bare);
    await runGitText(repo, ['push', '-q', '-u', 'origin', 'main']);

    // Create a second commit in a clone and push it to the bare remote.
    const cloneDir = (await tempDir('git-rebased-clone-')) + '/clone';
    await runGitText(path.dirname(cloneDir), ['clone', '-q', bare, cloneDir]);
    await runGitText(cloneDir, ['config', 'user.email', 'other@example.com']);
    await runGitText(cloneDir, ['config', 'user.name', 'Other User']);
    await commitFile(cloneDir, 'README.md', 'updated remotely\n', 'remote update');
    await runGitText(cloneDir, ['push', '-q', 'origin', 'main']);
    const remoteSha = (await runGitText(cloneDir, ['rev-parse', 'HEAD'])).trim();

    // The original repository has not fetched the new commit yet.
    const before = (await runGitText(repo, ['rev-parse', 'refs/remotes/origin/main'])).trim();
    expect(before).not.toBe(remoteSha);

    await fetchRemote(repo, 'origin');
    const after = (await runGitText(repo, ['rev-parse', 'refs/remotes/origin/main'])).trim();
    expect(after).toBe(remoteSha);

    await expect(fetchRemote(repo, 'missing')).rejects.toThrow();
  });

  it('reports failures from fetchRemote as GitError', async () => {
    const repo = await initRepo();
    await addRemote(repo, 'broken', 'file:///nonexistent/git-rebased/repo.git');
    await expect(fetchRemote(repo, 'broken')).rejects.toThrow();
    const result = await runGitBuffer(repo, ['remote', 'get-url', 'broken']);
    expect(result.stdout.toString('utf8').trim()).toBe('file:///nonexistent/git-rebased/repo.git');
  });
});

import { afterEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runGitBuffer, runGitText } from '../src/core/git';
import { MergeDocument } from '../src/core/mergeDocument';
import {
  loadMergeReviewInputs,
  parseCoAuthors,
  parseGitLog,
  parseNativeGitObjectUri,
  readCommitChangedFiles,
  readCommitFile,
  readHistoryLog,
  readMergeCommitFiles,
} from '../src/core/history';

const tempDirs: string[] = [];

async function tempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return fs.realpath(dir);
}

async function initRepo(): Promise<string> {
  const root = await tempDir('git-rebased-history-');
  await runGitText(root, ['init', '-q', '-b', 'main']);
  await runGitText(root, ['config', 'user.email', 'test@example.com']);
  await runGitText(root, ['config', 'user.name', 'Test User']);
  await runGitText(root, ['config', 'commit.gpgsign', 'false']);
  return root;
}

async function write(root: string, rel: string, content: string | Buffer): Promise<void> {
  const abs = path.join(root, rel);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, content);
}

async function commitAll(root: string, message: string): Promise<void> {
  await runGitText(root, ['add', '-A']);
  await runGitText(root, ['commit', '-qm', message]);
}

afterEach(async () => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('native git URI parsing', () => {
  it('extracts absolute path and commit ref from git object URIs', () => {
    const ref = 'a'.repeat(40);
    const query = JSON.stringify({ path: '/repo/src/app.ts', ref });
    expect(parseNativeGitObjectUri({ scheme: 'git', query })).toEqual({
      path: '/repo/src/app.ts',
      ref,
    });
    expect(
      parseNativeGitObjectUri({ scheme: 'git', query: encodeURIComponent(query) }),
    ).toEqual({ path: '/repo/src/app.ts', ref });
    expect(parseNativeGitObjectUri({ scheme: 'file', query })).toBeNull();
    expect(
      parseNativeGitObjectUri({ scheme: 'git', query: JSON.stringify({ path: '/a', ref: '~' }) }),
    ).toBeNull();
    expect(
      parseNativeGitObjectUri({ scheme: 'git', query: JSON.stringify({ path: '/a', ref: ':1' }) }),
    ).toBeNull();
    expect(parseNativeGitObjectUri({ scheme: 'git', query: '{bad' })).toBeNull();
    expect(parseNativeGitObjectUri(undefined)).toBeNull();
  });
});

describe('Git history parsing', () => {
  it('parses NUL-delimited log records including multi-line bodies and refs', () => {
    const h1 = 'a'.repeat(40);
    const h2 = 'b'.repeat(40);
    const h3 = 'c'.repeat(40);
    const fields = [
      h1,
      'aaaaaaa',
      `${h2} ${h3}`,
      'Alice',
      '2026-01-02T03:04:05+08:00',
      'HEAD -> main, tag: v1.0, origin/main',
      'Merge feature into main',
      'Merge feature into main\n\nBody line 1\nBody line 2\n',
    ];
    const second = [
      h2,
      'bbbbbbb',
      '',
      'Bob',
      '2026-01-01T00:00:00+00:00',
      '',
      'Second commit',
      'Second commit\n\nCo-authored-by: Claude Code <noreply@anthropic.com>\nCo-authored-by: Jane Doe <jane@example.com>\n',
    ];
    const output = [...fields, ...second].join('\0') + '\0';
    const commits = parseGitLog(output);
    expect(commits).toHaveLength(2);
    expect(commits[0]).toEqual({
      hash: h1,
      shortHash: 'aaaaaaa',
      parents: [h2, h3],
      author: 'Alice',
      date: '2026-01-02T03:04:05+08:00',
      subject: 'Merge feature into main',
      refs: ['HEAD -> main', 'tag: v1.0', 'origin/main'],
    });
    expect(commits[1].subject).toBe('Second commit');
    expect(commits[1].coAuthors).toEqual(['Claude Code', 'Jane Doe']);
    expect(commits[1].refs).toEqual([]);
    expect(commits[1].parents).toEqual([]);
    expect('coAuthors' in commits[0]).toBe(false);
  });

  it('extracts Co-authored-by trailers as co-authors', () => {
    const message = [
      'feat: add history details',
      '',
      'Body line mentioning Co-authored-by: Not A Trailer',
      'Co-authored-by: Claude Code <noreply@anthropic.com>',
      'co-authored-by: Jane Doe <jane@example.com>',
      'Co-Authored-By: Bob',
      'Signed-off-by: Alice <alice@example.com>',
      'Co-authored-by: Claude Code <noreply@anthropic.com>',
      'Co-authored-by: <email-only@example.com>',
      'Co-authored-by:   ',
    ].join('\r\n');
    expect(parseCoAuthors(message)).toEqual([
      'Claude Code',
      'Jane Doe',
      'Bob',
      '<email-only@example.com>',
    ]);
    expect(parseCoAuthors('Co-authored-by: Subject <s@example.com>\n')).toEqual([]);
    expect(parseCoAuthors('subject\n\nBody mentions Co-authored-by: Not A Trailer')).toEqual([]);
  });
});

describe('Git history repository queries', () => {
  it('reads recent commits with limit and hasMore', async () => {
    const root = await initRepo();
    await write(root, 'file.txt', 'one\n');
    await commitAll(root, 'first commit');
    await write(root, 'file.txt', 'two\n');
    await commitAll(root, 'second commit');
    await write(root, 'file.txt', 'three\n');
    await commitAll(
      root,
      'third commit\n\nCo-authored-by: Claude Code <noreply@anthropic.com>\nCo-authored-by: Jane Doe <jane@example.com>',
    );

    const limited = await readHistoryLog(root, 2);
    expect(limited.hasMore).toBe(true);
    expect(limited.commits.map((commit) => commit.subject)).toEqual([
      'third commit',
      'second commit',
    ]);
    expect(limited.commits[0].hash).toMatch(/^[0-9a-f]{40}$/);
    expect(limited.commits[0].shortHash.length).toBeGreaterThanOrEqual(4);
    expect(limited.commits[0].refs.join(',')).toContain('HEAD -> main');
    expect(limited.commits[0].coAuthors).toEqual(['Claude Code', 'Jane Doe']);

    const all = await readHistoryLog(root, 10);
    expect(all.hasMore).toBe(false);
    expect(all.commits.map((commit) => commit.subject)).toEqual([
      'third commit',
      'second commit',
      'first commit',
    ]);
  });

  it('returns an empty log for a repository without commits', async () => {
    const root = await initRepo();
    expect(await readHistoryLog(root, 10)).toEqual({ commits: [], hasMore: false });
  });

  it('lists files handled by a merge and loads parent/result contents', async () => {
    const root = await initRepo();
    await write(root, 'shared.txt', 'a\nb\nc\n');
    await write(root, 'both.txt', 'base\n');
    await commitAll(root, 'base commit');

    await runGitText(root, ['checkout', '-qb', 'feature']);
    await write(root, 'shared.txt', 'a\nb-feature\nc\n');
    await write(root, 'both.txt', 'feature\n');
    await write(root, 'feature-only.txt', 'feature only\n');
    await commitAll(root, 'feature work');

    await runGitText(root, ['checkout', '-q', 'main']);
    await write(root, 'shared.txt', 'a\nb-main\nc\n');
    await write(root, 'both.txt', 'main\n');
    await write(root, 'main-only.txt', 'main only\n');
    await commitAll(root, 'main work');

    const merge = await runGitBuffer(root, ['merge', 'feature'], { allowFailure: true });
    expect(merge.code).not.toBe(0);

    await write(root, 'shared.txt', 'a\nb-resolved\nc\n');
    await write(root, 'both.txt', 'main\n');
    await write(root, 'evil.txt', 'manual merge edit\n');
    await commitAll(root, 'merge feature');

    const log = await readHistoryLog(root, 10);
    const mergeCommit = log.commits[0];
    expect(mergeCommit.subject).toBe('merge feature');
    expect(mergeCommit.parents).toHaveLength(2);

    const files = await readMergeCommitFiles(root, mergeCommit.hash);
    expect(files.map((file) => [file.path, file.name, file.status])).toEqual([
      ['both.txt', 'both.txt', 'modified'],
      ['evil.txt', 'evil.txt', 'added'],
      ['shared.txt', 'shared.txt', 'modified'],
    ]);

    const review = await loadMergeReviewInputs(root, mergeCommit.hash, 'shared.txt');
    expect(review.binary).toBe(false);
    expect(review.summary.parents).toEqual(mergeCommit.parents);
    expect(review.left.lines).toEqual(['a', 'b-main', 'c']);
    expect(review.right.lines).toEqual(['a', 'b-feature', 'c']);
    expect(review.result.lines).toEqual(['a', 'b-resolved', 'c']);
    expect(review.leftInfo.commit).toBeTruthy();
    expect(review.leftInfo.subject).toBe('main work');
    expect(review.rightInfo.subject).toBe('feature work');

    const evilReview = await loadMergeReviewInputs(root, mergeCommit.hash, 'evil.txt');
    expect(evilReview.left.exists).toBe(false);
    expect(evilReview.right.exists).toBe(false);
    expect(evilReview.result.lines).toEqual(['manual merge edit']);

    const nonMerge = log.commits.find((commit) => commit.subject === 'main work')!;
    expect(await readMergeCommitFiles(root, nonMerge.hash)).toEqual([]);
    await expect(
      loadMergeReviewInputs(root, nonMerge.hash, 'shared.txt'),
    ).rejects.toThrow('NOT_MERGE');
  });

  it('lists changed files for regular commits including renames and root commits', async () => {
    const root = await initRepo();
    await write(root, 'a.txt', 'one\n');
    await write(root, 'dir/old.txt', 'old\n');
    await write(root, 'gone.txt', 'gone\n');
    await commitAll(root, 'root commit');
    const rootCommit = (await readHistoryLog(root, 1)).commits[0];

    await write(root, 'a.txt', 'two\n');
    await write(root, 'added.txt', 'added\n');
    await fs.rm(path.join(root, 'gone.txt'));
    await runGitText(root, ['mv', 'dir/old.txt', 'dir/new.txt']);
    await commitAll(root, 'second commit');
    const second = (await readHistoryLog(root, 1)).commits[0];

    expect(
      (await readCommitChangedFiles(root, second.hash)).map((file) => [
        file.path,
        file.status,
        file.oldPath,
      ]),
    ).toEqual([
      ['a.txt', 'modified', undefined],
      ['added.txt', 'added', undefined],
      ['dir/new.txt', 'renamed', 'dir/old.txt'],
      ['gone.txt', 'deleted', undefined],
    ]);

    expect(
      (await readCommitChangedFiles(root, rootCommit.hash)).map((file) => [
        file.path,
        file.status,
      ]),
    ).toEqual([
      ['a.txt', 'added'],
      ['dir/old.txt', 'added'],
      ['gone.txt', 'added'],
    ]);
  });

  it('detects binary files and missing paths at a commit', async () => {
    const root = await initRepo();
    await write(root, 'data.bin', Buffer.from([0, 1, 2, 3, 0, 255]));
    await commitAll(root, 'add binary');
    const log = await readHistoryLog(root, 1);
    const hash = log.commits[0].hash;
    const binary = await readCommitFile(root, hash, 'data.bin');
    expect(binary.exists).toBe(true);
    expect(binary.binary).toBe(true);
    expect(binary.lines).toEqual([]);
    const missing = await readCommitFile(root, hash, 'missing.txt');
    expect(missing).toEqual({ exists: false, binary: false, lines: [] });
  });
});

describe('merge review document', () => {
  it('uses the base revision as the read-only result while aligning both parents', () => {
    const result = ['a', 'b-resolved', 'c', 'd'];
    const left = ['a', 'b-main', 'c', 'd'];
    const right = ['a', 'b-feature', 'c', 'd'];
    const doc = new MergeDocument(result, left, right, { reviewResultFromBase: true });
    expect(doc.getResultLines()).toEqual(result);
    const rows = doc.buildRows();
    expect(rows.map((row) => [row.leftText, row.resultText, row.rightText])).toEqual([
      ['a', 'a', 'a'],
      ['b-main', 'b-resolved', 'b-feature'],
      ['c', 'c', 'c'],
      ['d', 'd', 'd'],
    ]);
  });
});

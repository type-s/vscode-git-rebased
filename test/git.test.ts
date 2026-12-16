import { afterEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  abortOperation,
  acceptWholeSide,
  applyTextResolution,
  continueOperation,
  extractMergeSource,
  findRepoRoot,
  getBlameInfo,
  getRevisionInfo,
  inspectRepo,
  loadMergeInputs,
  parseLsFilesUnmerged,
  parsePorcelainV2,
  revertConflictResolution,
  runGitBuffer,
  runGitText,
} from '../src/core/git';
import { decodeText, serializeText } from '../src/core/text';

const tempDirs: string[] = [];

async function tempRepo(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'git-rebased-test-'));
  tempDirs.push(dir);
  await runGitText(dir, ['init', '-q', '-b', 'main']);
  await runGitText(dir, ['config', 'user.email', 'test@example.com']);
  await runGitText(dir, ['config', 'user.name', 'Test User']);
  await runGitText(dir, ['config', 'commit.gpgsign', 'false']);
  return fs.realpath(dir);
}

async function writeFile(dir: string, rel: string, content: string | Buffer): Promise<void> {
  const target = path.join(dir, rel);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, content);
}

async function commitAll(dir: string, message: string): Promise<void> {
  await runGitText(dir, ['add', '-A']);
  await runGitText(dir, ['commit', '-qm', message]);
}

async function gitFailure(dir: string, args: string[]): Promise<void> {
  const result = await runGitBuffer(dir, args, { allowFailure: true });
  expect(result.code).not.toBe(0);
}

afterEach(async () => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

/** base -> main changes b to "main", feature changes b to "feature". */
async function makeMergeConflict(): Promise<string> {
  const dir = await tempRepo();
  await writeFile(dir, 'f.txt', 'line1\nold\nline3\n');
  await writeFile(dir, 'other.txt', 'keep\n');
  await commitAll(dir, 'base');
  await runGitText(dir, ['checkout', '-qb', 'feature']);
  await writeFile(dir, 'f.txt', 'line1\nfeature\nline3\n');
  await commitAll(dir, 'feature change');
  await runGitText(dir, ['checkout', '-q', 'main']);
  await writeFile(dir, 'f.txt', 'line1\nmain\nline3\n');
  await commitAll(dir, 'main change');
  await gitFailure(dir, ['merge', 'feature']);
  return dir;
}

describe('text helpers', () => {
  it('decodes and re-serializes LF, CRLF, BOM, trailing newline and empty text', () => {
    const crlf = decodeText('﻿a\r\nb\r\n');
    expect(crlf.lines).toEqual(['a', 'b']);
    expect(crlf.meta).toEqual({ eol: '\r\n', trailingNewline: true, bom: true });
    expect(serializeText(crlf.lines, crlf.meta)).toBe('﻿a\r\nb\r\n');

    const noTrailing = decodeText('a\nb');
    expect(noTrailing.lines).toEqual(['a', 'b']);
    expect(noTrailing.meta).toEqual({ eol: '\n', trailingNewline: false, bom: false });
    expect(serializeText(noTrailing.lines, noTrailing.meta)).toBe('a\nb');

    expect(decodeText('')).toEqual({
      lines: [],
      meta: { eol: '\n', trailingNewline: false, bom: false },
    });
    const blank = decodeText('\n');
    expect(blank.lines).toEqual(['']);
    expect(blank.meta.trailingNewline).toBe(true);
    expect(serializeText(blank.lines, blank.meta)).toBe('\n');
    expect(serializeText([], { eol: '\n', trailingNewline: true, bom: true })).toBe('');
  });
});

describe('git parsers', () => {
  it('extracts merged branch names from MERGE_MSG', () => {
    expect(extractMergeSource("Merge branch 'jb/updates' into jb/feature\n")).toBe('jb/updates');
    expect(extractMergeSource("Merge branch 'feature'\n")).toBe('feature');
    expect(extractMergeSource("Merge remote-tracking branch 'origin/main' into feature\n")).toBe(
      'origin/main',
    );
    expect(extractMergeSource("Merge tag 'v1.2.3'\n")).toBe('v1.2.3');
    expect(extractMergeSource("Merge commit 'abcdef1234567890'\n")).toBe('abcdef1');
    expect(extractMergeSource('Squashed commit of the following:\n')).toBeNull();
  });

  it('parses porcelain v2 and ls-files -u output', () => {
    const porcelain = parsePorcelainV2(
      '# branch.oid abc\x00# branch.head main\x00u UU N... 100644 100644 100644 100644 h1 h2 h3 dir/f.txt\x00',
    );
    expect(porcelain.branchHead).toBe('main');
    expect(porcelain.unmerged.get('dir/f.txt')).toBe('UU');

    const conflicts = parseLsFilesUnmerged(
      '100644 aaa111 1\tdir/f.txt\x00100755 bbb222 2\tdir/f.txt\x00100644 ccc333 3\tdir/f.txt\x00',
    );
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].path).toBe('dir/f.txt');
    expect(conflicts[0].stages[2]).toEqual({ mode: '100755', hash: 'bbb222', stage: 2 });
  });
});

describe('merge conflict flow', () => {
  it('inspects a merge conflict with branch labels and sides', async () => {
    const dir = await makeMergeConflict();
    expect(await findRepoRoot(dir)).toBe(dir);
    const inspection = await inspectRepo(dir);
    expect(inspection.operation.kind).toBe('merge');
    expect(inspection.operation.summary).toEqual({ type: 'merge', theirs: 'feature', ours: 'main' });
    expect(inspection.operation.leftLabel).toBe('main');
    expect(inspection.operation.rightLabel).toBe('feature');
    expect(inspection.operation.canAbort).toBe(true);
    expect(inspection.conflicts.map((c) => c.path)).toEqual(['f.txt']);
    expect(inspection.conflicts[0].xy).toBe('UU');
    expect(inspection.sideRefs).toEqual({ left: 'HEAD', right: expect.any(String) });

    const inputs = await loadMergeInputs(dir, inspection, inspection.conflicts[0]);
    expect(inputs.binary).toBe(false);
    expect(inputs.baseLines).toEqual(['line1', 'old', 'line3']);
    expect(inputs.leftLines).toEqual(['line1', 'main', 'line3']);
    expect(inputs.rightLines).toEqual(['line1', 'feature', 'line3']);
    expect(inputs.leftStatus).toBe('modified');
    expect(inputs.rightStatus).toBe('modified');
  });

  it('accepts one side, reverts the resolution, and finishes the merge', async () => {
    const dir = await makeMergeConflict();
    let inspection = await inspectRepo(dir);
    const conflict = inspection.conflicts[0];
    const stages = conflict.stages;

    await acceptWholeSide(dir, inspection, conflict, 'left');
    expect((await fs.readFile(path.join(dir, 'f.txt'), 'utf8')).trim()).toBe('line1\nmain\nline3');
    inspection = await inspectRepo(dir);
    expect(inspection.conflicts).toHaveLength(0);
    expect(inspection.operation.kind).toBe('merge');
    // The resolution equals ours, so index now has a stage-0 entry for f.txt.
    const indexEntry = await runGitText(dir, ['ls-files', '-s', 'f.txt']);
    expect(indexEntry).toMatch(/^100644 [0-9a-f]+ 0\tf\.txt/);

    // Revert the resolution: file returns to an unmerged state with markers.
    await revertConflictResolution(dir, 'f.txt', stages);
    inspection = await inspectRepo(dir);
    expect(inspection.conflicts.map((c) => c.path)).toEqual(['f.txt']);
    const conflicted = await fs.readFile(path.join(dir, 'f.txt'), 'utf8');
    expect(conflicted).toContain('<<<<<<<');
    expect(conflicted).toContain('main');
    expect(conflicted).toContain('feature');

    // Resolve with a manual result and finish the merge.
    await applyTextResolution(dir, 'f.txt', ['line1', 'merged', 'line3'], {
      eol: '\n',
      trailingNewline: true,
      bom: false,
    });
    inspection = await inspectRepo(dir);
    expect(inspection.conflicts).toHaveLength(0);
    await continueOperation(dir, 'merge');
    inspection = await inspectRepo(dir);
    expect(inspection.operation.kind).toBe('none');
    const log = await runGitText(dir, ['log', '-1', '--pretty=%P']);
    expect(log.trim().split(' ')).toHaveLength(2); // merge commit with two parents
    expect((await fs.readFile(path.join(dir, 'f.txt'), 'utf8')).trim()).toBe('line1\nmerged\nline3');
  });

  it('supports aborting a merge', async () => {
    const dir = await makeMergeConflict();
    let inspection = await inspectRepo(dir);
    expect(inspection.operation.kind).toBe('merge');
    await abortOperation(dir, 'merge');
    inspection = await inspectRepo(dir);
    expect(inspection.operation.kind).toBe('none');
    expect(inspection.conflicts).toHaveLength(0);
    expect((await fs.readFile(path.join(dir, 'f.txt'), 'utf8')).trim()).toBe('line1\nmain\nline3');
  });

  it('handles binary conflicts', async () => {
    const dir = await tempRepo();
    await writeFile(dir, 'bin.dat', Buffer.from([0, 1, 2, 3]));
    await commitAll(dir, 'base');
    await runGitText(dir, ['checkout', '-qb', 'feature']);
    await writeFile(dir, 'bin.dat', Buffer.from([0, 1, 2, 9, 9]));
    await commitAll(dir, 'feature binary');
    await runGitText(dir, ['checkout', '-q', 'main']);
    await writeFile(dir, 'bin.dat', Buffer.from([0, 1, 8, 8]));
    await commitAll(dir, 'main binary');
    await gitFailure(dir, ['merge', 'feature']);

    let inspection = await inspectRepo(dir);
    expect(inspection.conflicts.map((c) => c.path)).toEqual(['bin.dat']);
    const conflict = inspection.conflicts[0];
    const inputs = await loadMergeInputs(dir, inspection, conflict);
    expect(inputs.binary).toBe(true);
    await acceptWholeSide(dir, inspection, conflict, 'right');
    await continueOperation(dir, 'merge');
    inspection = await inspectRepo(dir);
    expect(inspection.operation.kind).toBe('none');
    expect(await fs.readFile(path.join(dir, 'bin.dat'))).toEqual(Buffer.from([0, 1, 2, 9, 9]));
  });

  it('handles modify/delete conflicts including deletion resolutions', async () => {
    const dir = await tempRepo();
    await writeFile(dir, 'gone.txt', 'a\nb\n');
    await commitAll(dir, 'base');
    await runGitText(dir, ['checkout', '-qb', 'feature']);
    await fs.rm(path.join(dir, 'gone.txt'));
    await commitAll(dir, 'delete');
    await runGitText(dir, ['checkout', '-q', 'main']);
    await writeFile(dir, 'gone.txt', 'a\nchanged\n');
    await commitAll(dir, 'modify');
    await gitFailure(dir, ['merge', 'feature']);

    const inspection = await inspectRepo(dir);
    expect(inspection.conflicts[0].path).toBe('gone.txt');
    const inputs = await loadMergeInputs(dir, inspection, inspection.conflicts[0]);
    expect(inputs.rightStatus).toBe('deleted');
    expect(inputs.leftStatus).toBe('modified');
    expect(inputs.rightLines).toEqual([]);

    // Accept "theirs" (deleted side) -> file is removed and deletion is staged.
    await acceptWholeSide(dir, inspection, inspection.conflicts[0], 'right');
    const status = await runGitText(dir, ['status', '--porcelain=v1']);
    expect(status).toContain('D  gone.txt');
    await expect(fs.access(path.join(dir, 'gone.txt'))).rejects.toThrow();
    const after = await inspectRepo(dir);
    expect(after.conflicts).toHaveLength(0);
  });
});

describe('rebase, cherry-pick and revert flows', () => {
  it('maps rebase sides so the local branch is on the left', async () => {
    const dir = await tempRepo();
    await writeFile(dir, 'f.txt', 'a\nold\nc\n');
    await commitAll(dir, 'base');
    await runGitText(dir, ['checkout', '-qb', 'feature']);
    await writeFile(dir, 'f.txt', 'a\nFEATURE\nc\n');
    await commitAll(dir, 'feature1');
    await runGitText(dir, ['checkout', '-q', 'main']);
    await writeFile(dir, 'f.txt', 'a\nMAIN\nc\n');
    await commitAll(dir, 'main1');
    await runGitText(dir, ['checkout', '-q', 'feature']);
    await gitFailure(dir, ['rebase', 'main']);

    let inspection = await inspectRepo(dir);
    expect(inspection.operation.kind).toBe('rebase');
    expect(inspection.operation.summary).toEqual({ type: 'rebase', branch: 'feature', onto: 'main' });
    expect(inspection.operation.leftLabel).toBe('feature');
    expect(inspection.operation.rightLabel).toBe('main');
    const conflict = inspection.conflicts[0];
    const inputs = await loadMergeInputs(dir, inspection, conflict);
    // Left = local branch being rebased (git stage 3), right = upstream (git stage 2).
    expect(conflict.stages[2]?.stage).toBe(2);
    expect(inputs.leftLines).toEqual(['a', 'FEATURE', 'c']);
    expect(inputs.rightLines).toEqual(['a', 'MAIN', 'c']);
    expect(inputs.leftStatus).toBe('modified');

    await applyTextResolution(dir, 'f.txt', ['a', 'FEATURE+MAIN', 'c'], {
      eol: '\n',
      trailingNewline: true,
      bom: false,
    });
    await continueOperation(dir, 'rebase');
    inspection = await inspectRepo(dir);
    expect(inspection.operation.kind).toBe('none');
    expect(inspection.conflicts).toHaveLength(0);
    expect((await fs.readFile(path.join(dir, 'f.txt'), 'utf8')).trim()).toBe('a\nFEATURE+MAIN\nc');
    const head = await runGitText(dir, ['log', '-1', '--pretty=%s']);
    expect(head.trim()).toBe('feature1');
    const parents = await runGitText(dir, ['log', '-1', '--pretty=%P']);
    const mainSha = (await runGitText(dir, ['rev-parse', 'main'])).trim();
    expect(parents.trim()).toBe(mainSha);
  });

  it('inspects and aborts cherry-pick conflicts', async () => {
    const dir = await tempRepo();
    await writeFile(dir, 'f.txt', 'a\nold\nc\n');
    await commitAll(dir, 'base');
    await runGitText(dir, ['checkout', '-qb', 'feature']);
    await writeFile(dir, 'f.txt', 'a\nFEATURE\nc\n');
    await commitAll(dir, 'picked commit');
    await runGitText(dir, ['checkout', '-q', 'main']);
    await writeFile(dir, 'f.txt', 'a\nMAIN\nc\n');
    await commitAll(dir, 'main change');
    await gitFailure(dir, ['cherry-pick', 'feature']);

    let inspection = await inspectRepo(dir);
    expect(inspection.operation.kind).toBe('cherryPick');
    expect(inspection.operation.summary).toMatchObject({ type: 'cherryPick', branch: 'main' });
    const inputs = await loadMergeInputs(dir, inspection, inspection.conflicts[0]);
    expect(inputs.leftLines).toEqual(['a', 'MAIN', 'c']);
    expect(inputs.rightLines).toEqual(['a', 'FEATURE', 'c']);

    // Accept the picked commit's side and continue.
    await acceptWholeSide(dir, inspection, inspection.conflicts[0], 'right');
    await continueOperation(dir, 'cherryPick');
    inspection = await inspectRepo(dir);
    expect(inspection.operation.kind).toBe('none');
    expect((await fs.readFile(path.join(dir, 'f.txt'), 'utf8')).trim()).toBe('a\nFEATURE\nc');
    expect((await runGitText(dir, ['log', '-1', '--pretty=%s'])).trim()).toBe('picked commit');

    // Create another conflict (re-applying the previous main commit) and abort it.
    await gitFailure(dir, ['cherry-pick', 'main']);
    inspection = await inspectRepo(dir);
    expect(inspection.operation.kind).toBe('cherryPick');
    await abortOperation(dir, 'cherryPick');
    inspection = await inspectRepo(dir);
    expect(inspection.operation.kind).toBe('none');
    expect(inspection.conflicts).toHaveLength(0);
    expect((await fs.readFile(path.join(dir, 'f.txt'), 'utf8')).trim()).toBe('a\nFEATURE\nc');
  });

  it('inspects and aborts revert conflicts', async () => {
    const dir = await tempRepo();
    await writeFile(dir, 'f.txt', 'a\nold\nc\n');
    await commitAll(dir, 'base');
    await writeFile(dir, 'f.txt', 'a\nchanged\nc\n');
    await commitAll(dir, 'change');
    await writeFile(dir, 'f.txt', 'a\nlater\nc\n');
    await commitAll(dir, 'later');
    await gitFailure(dir, ['revert', 'HEAD~1']);
    let inspection = await inspectRepo(dir);
    expect(inspection.operation.kind).toBe('revert');
    expect(inspection.operation.canAbort).toBe(true);
    await abortOperation(dir, 'revert');
    inspection = await inspectRepo(dir);
    expect(inspection.operation.kind).toBe('none');
    expect(inspection.conflicts).toHaveLength(0);
  });
});

describe('revision info and blame', () => {
  it('returns commit metadata and blame for a conflict side', async () => {
    const dir = await makeMergeConflict();
    const inspection = await inspectRepo(dir);
    const left = await getRevisionInfo(dir, 'main', inspection.sideRefs.left);
    expect(left.label).toBe('main');
    expect(left.author).toBe('Test User');
    expect(left.subject).toBe('main change');
    expect(left.commit).toMatch(/^[0-9a-f]{7,}$/);

    const right = await getRevisionInfo(dir, 'feature', inspection.sideRefs.right);
    expect(right.subject).toBe('feature change');

    const blame = await getBlameInfo(dir, inspection.sideRefs.right, 'f.txt', 2);
    expect(blame).toMatchObject({ line: 2, author: 'Test User', subject: 'feature change' });
    expect(await getBlameInfo(dir, undefined, 'f.txt', 1)).toBeNull();
  });
});

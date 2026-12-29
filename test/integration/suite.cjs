const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vscode = require('vscode');

function git(repo, args) {
  return cp.execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
}
function gitAllowFail(repo, args) {
  return cp.spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
}
async function waitFor(fn, timeout = 10000, label = 'condition') {
  const start = Date.now();
  let lastError;
  while (Date.now() - start < timeout) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`);
}
function tabLabels() {
  return vscode.window.tabGroups.all.flatMap((group) => group.tabs.map((tab) => tab.label));
}
function norm(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
}

async function run() {
  const repo = norm(process.env.GIT_REBASED_TEST_REPO);
  console.log('[integration] repo:', repo);
  const folders = (vscode.workspace.workspaceFolders || []).map((f) => norm(f.uri.fsPath));
  assert.ok(folders.includes(repo), `workspace folder should include ${repo}, got ${folders}`);
  assert.equal(vscode.workspace.isTrusted, true, 'workspace should be trusted in tests');

  const ext = vscode.extensions.getExtension('thinkdream.git-rebased');
  assert.ok(ext, 'extension thinkdream.git-rebased should be installed');
  const api = await ext.activate();
  const controller = api.controller;
  const manager = controller.manager;

  // 1. Initial detection & auto-open of the Conflicts dialog.
  const snap = await waitFor(() => {
    const s = manager.getSnapshot(repo);
    return s && s.unresolved.length === 2 ? s : null;
  }, 12000, 'initial conflict snapshot');
  assert.equal(snap.inspection.operation.kind, 'merge');
  assert.deepEqual(snap.unresolved.map((f) => f.path), ['f.txt', 'g.txt']);
  const f = snap.unresolved.find((x) => x.path === 'f.txt');
  const g = snap.unresolved.find((x) => x.path === 'g.txt');
  assert.equal(f.hardConflicts, 1);
  assert.equal(f.simpleConflicts, 0);
  assert.equal(g.hardConflicts, 0);
  assert.equal(g.simpleConflicts, 1);
  assert.equal(snap.state.canResolveAllSimple, true);
  assert.equal(snap.state.canFinish, false);
  assert.equal(snap.state.operation.leftLabel, 'main');
  assert.equal(snap.state.operation.rightLabel, 'feature');
  await waitFor(() => tabLabels().includes('Conflicts'), 8000, 'Conflicts tab to open automatically');
  await waitFor(() => controller.conflictsPanels.isReady(repo), 8000, 'Conflicts webview to send ready');
  console.log('[integration] auto-open Conflicts tab ok (webview ready)');

  // 2. Resolve All Simple Conflicts command resolves only g.txt.
  await vscode.commands.executeCommand('gitRebased.resolveSimpleConflicts');
  const afterSimple = await waitFor(() => {
    const s = manager.getSnapshot(repo);
    return s && s.unresolved.length === 1 ? s : null;
  }, 8000, 'simple conflicts resolved');
  assert.deepEqual(afterSimple.unresolved.map((x) => x.path), ['f.txt']);
  assert.deepEqual(afterSimple.resolved.map((x) => x.path), ['g.txt']);
  assert.equal(fs.readFileSync(path.join(repo, 'g.txt'), 'utf8'), 'HELLO WORLD\nsep\n');
  assert.match(git(repo, ['status', '--porcelain=v1']), /M {2}g\.txt/);
  console.log('[integration] resolve simple conflicts ok');

  // 3. Open Merge Revisions for f.txt via the tree command argument shape.
  const node = {
    kind: 'file',
    root: repo,
    file: { path: 'f.txt', name: 'f.txt', directory: '', absolutePath: path.join(repo, 'f.txt') },
  };
  await vscode.commands.executeCommand('gitRebased.resolveFile', node);
  await waitFor(
    () => tabLabels().some((l) => l.startsWith('Merge Revisions: f.txt')),
    8000,
    'Merge Revisions tab',
  );
  await waitFor(() => controller.mergePanels.isReady(repo, 'f.txt'), 8000, 'Merge webview to send ready');
  const initState = await manager.buildMergeInit(repo, 'f.txt');
  assert.equal(initState.binary, false);
  assert.equal(initState.rightText, 'a\nFEATURE\nc');
  assert.equal(initState.leftText, 'a\nMAIN\nc');
  assert.equal(initState.leftInfo.label, 'main');
  assert.equal(initState.rightInfo.label, 'feature');
  assert.equal(initState.savedState, undefined);
  console.log('[integration] merge window init ok');

  // 4. Partial save (Save and Close): file remains unmerged, progress is tracked and restorable.
  const partialState = {
    choices: [{ id: 0, leftChoice: 'accepted', rightChoice: 'ignored', simpleMerged: false, manual: false }],
    units: [
      { kind: 'equal', baseLine: 0, resultLines: ['a'] },
      { kind: 'block', blockId: 0, resultLines: ['MAIN'] },
      { kind: 'equal', baseLine: 2, resultLines: ['c'] },
    ],
  };
  await manager.savePartial(repo, 'f.txt', ['a', 'MAIN', 'c'], partialState);
  let s = manager.getSnapshot(repo);
  assert.equal(s.unresolved.length, 1);
  assert.equal(s.unresolved[0].hasProgress, true);
  assert.equal(s.unresolved[0].resolvedConflicts, 1);
  assert.equal(s.unresolved[0].totalConflicts, 1);
  assert.match(git(repo, ['ls-files', '-u', 'f.txt']), /f\.txt/);
  const reopened = await manager.buildMergeInit(repo, 'f.txt');
  assert.ok(reopened.savedState, 'saved partial state should be passed back to the merge window');
  assert.equal(reopened.savedState.choices[0].leftChoice, 'accepted');
  console.log('[integration] partial save ok');

  // 5. Apply a manual merge result, then revert it through the tree command.
  await manager.applyTextResult(repo, 'f.txt', ['a', 'MERGED', 'c']);
  s = manager.getSnapshot(repo);
  assert.equal(s.unresolved.length, 0);
  assert.deepEqual(s.resolved.map((x) => x.path), ['f.txt', 'g.txt']);
  assert.equal(s.state.canFinish, true);
  assert.equal(fs.readFileSync(path.join(repo, 'f.txt'), 'utf8'), 'a\nMERGED\nc\n');

  await vscode.commands.executeCommand('gitRebased.tree.revert', node);
  s = await waitFor(() => {
    const cur = manager.getSnapshot(repo);
    return cur && cur.unresolved.length === 1 ? cur : null;
  }, 8000, 'reverted conflict');
  assert.deepEqual(s.unresolved.map((x) => x.path), ['f.txt']);
  assert.match(fs.readFileSync(path.join(repo, 'f.txt'), 'utf8'), /<<<<<<< /);
  assert.deepEqual(s.resolved.map((x) => x.path), ['g.txt']);
  console.log('[integration] apply + revert ok');

  // 6. Accept Yours from the palette with f.txt active in the editor.
  const doc = await vscode.workspace.openTextDocument(path.join(repo, 'f.txt'));
  await vscode.window.showTextDocument(doc);
  await vscode.commands.executeCommand('gitRebased.acceptYours');
  s = await waitFor(() => {
    const cur = manager.getSnapshot(repo);
    return cur && cur.unresolved.length === 0 && cur.resolved.length === 2 ? cur : null;
  }, 8000, 'accepted yours');
  assert.equal(fs.readFileSync(path.join(repo, 'f.txt'), 'utf8'), 'a\nMAIN\nc\n');
  assert.equal(s.state.canFinish, true);
  console.log('[integration] accept yours via command ok');

  // 7. Locale switch updates panel titles (auto -> zh -> en).
  await vscode.workspace
    .getConfiguration('gitRebased')
    .update('language', 'zh', vscode.ConfigurationTarget.Global);
  await waitFor(() => tabLabels().includes('冲突'), 8000, 'localized Conflicts tab title');
  await vscode.workspace
    .getConfiguration('gitRebased')
    .update('language', 'auto', vscode.ConfigurationTarget.Global);
  await waitFor(() => tabLabels().includes('Conflicts'), 8000, 'Conflicts tab title restored');
  console.log('[integration] locale switch ok');

  // 8. Accept and Finish completes the merge commit.
  await vscode.commands.executeCommand('gitRebased.finishOperation');
  s = await waitFor(() => {
    const cur = manager.getSnapshot(repo);
    return cur &&
      cur.inspection.operation.kind === 'none' &&
      cur.unresolved.length === 0 &&
      cur.resolved.length === 0
      ? cur
      : null;
  }, 10000, 'merge finished');
  const parents = git(repo, ['log', '-1', '--pretty=%P']).trim().split(' ').filter(Boolean);
  assert.equal(parents.length, 2, 'merge commit should have two parents');
  assert.equal(fs.readFileSync(path.join(repo, 'f.txt'), 'utf8'), 'a\nMAIN\nc\n');
  assert.equal(fs.readFileSync(path.join(repo, 'g.txt'), 'utf8'), 'HELLO WORLD\nsep\n');
  console.log('[integration] accept and finish merge ok');

  // 9. Rebase conflict flow: inspect sides and finish with a manual result.
  git(repo, ['checkout', '-qb', 'topic']);
  fs.writeFileSync(path.join(repo, 'f.txt'), 'a\nTOPIC\nc\n');
  git(repo, ['commit', '-qam', 'topic change']);
  git(repo, ['checkout', '-q', 'main']);
  fs.writeFileSync(path.join(repo, 'f.txt'), 'a\nMAIN2\nc\n');
  git(repo, ['commit', '-qam', 'main change 2']);
  git(repo, ['checkout', '-q', 'topic']);
  assert.notEqual(gitAllowFail(repo, ['rebase', 'main']).status, 0);
  await vscode.commands.executeCommand('gitRebased.refresh');
  s = await waitFor(() => {
    const cur = manager.getSnapshot(repo);
    return cur && cur.inspection.operation.kind === 'rebase' && cur.unresolved.length === 1 ? cur : null;
  }, 10000, 'rebase conflict snapshot');
  assert.deepEqual(s.state.operation.summary, { type: 'rebase', branch: 'topic', onto: 'main' });
  const rebaseInit = await manager.buildMergeInit(repo, 'f.txt');
  assert.equal(rebaseInit.leftText, 'a\nTOPIC\nc', 'left side should be the local branch being rebased');
  assert.equal(rebaseInit.rightText, 'a\nMAIN2\nc', 'right side should be the upstream (onto) side');
  await manager.applyTextResult(repo, 'f.txt', ['a', 'TOPIC+MAIN2', 'c']);
  await vscode.commands.executeCommand('gitRebased.finishOperation');
  await waitFor(() => {
    const cur = manager.getSnapshot(repo);
    return cur && cur.inspection.operation.kind === 'none' && cur.unresolved.length === 0 ? cur : null;
  }, 10000, 'rebase finished');
  assert.equal(fs.readFileSync(path.join(repo, 'f.txt'), 'utf8'), 'a\nTOPIC+MAIN2\nc\n');
  assert.equal(git(repo, ['log', '-1', '--pretty=%s']).trim(), 'topic change');
  console.log('[integration] rebase finish ok');

  // 10. Cherry-pick conflict + abort.
  git(repo, ['checkout', '-q', 'main']);
  fs.writeFileSync(path.join(repo, 'f.txt'), 'a\nMAIN3\nc\n');
  git(repo, ['commit', '-qam', 'main change 3']);
  assert.notEqual(gitAllowFail(repo, ['cherry-pick', 'topic']).status, 0);
  await vscode.commands.executeCommand('gitRebased.refresh');
  s = await waitFor(() => {
    const cur = manager.getSnapshot(repo);
    return cur && cur.inspection.operation.kind === 'cherryPick' ? cur : null;
  }, 10000, 'cherry-pick conflict');
  assert.equal(s.unresolved.length, 1);
  await manager.abort(repo);
  s = manager.getSnapshot(repo);
  assert.equal(s.inspection.operation.kind, 'none');
  assert.equal(s.unresolved.length, 0);
  assert.equal(fs.readFileSync(path.join(repo, 'f.txt'), 'utf8'), 'a\nMAIN3\nc\n');
  console.log('[integration] abort cherry-pick ok');

  // 11. Binary conflict: choose a side in the merge model and finish the merge.
  git(repo, ['checkout', '-qb', 'bintopic']);
  fs.writeFileSync(path.join(repo, 'bin.dat'), Buffer.from([0, 1, 2, 9, 9]));
  git(repo, ['add', 'bin.dat']);
  git(repo, ['commit', '-qm', 'binary topic']);
  git(repo, ['checkout', '-q', 'main']);
  fs.writeFileSync(path.join(repo, 'bin.dat'), Buffer.from([0, 1, 8, 8]));
  git(repo, ['add', 'bin.dat']);
  git(repo, ['commit', '-qm', 'binary main']);
  assert.notEqual(gitAllowFail(repo, ['merge', 'bintopic']).status, 0);
  await vscode.commands.executeCommand('gitRebased.refresh');
  s = await waitFor(() => {
    const cur = manager.getSnapshot(repo);
    return cur && cur.unresolved.some((x) => x.path === 'bin.dat') ? cur : null;
  }, 10000, 'binary conflict snapshot');
  assert.equal(s.unresolved[0].binary, true);
  const binInit = await manager.buildMergeInit(repo, 'bin.dat');
  assert.equal(binInit.binary, true);
  await manager.applyBinaryResult(repo, 'bin.dat', 'right');
  await vscode.commands.executeCommand('gitRebased.finishOperation');
  await waitFor(() => {
    const cur = manager.getSnapshot(repo);
    return cur && cur.inspection.operation.kind === 'none' && cur.unresolved.length === 0 ? cur : null;
  }, 10000, 'binary merge finished');
  assert.deepEqual([...fs.readFileSync(path.join(repo, 'bin.dat'))], [0, 1, 2, 9, 9]);
  console.log('[integration] binary conflict flow ok');

  // 12. Git remotes management: Git Remotes dialog, tree view, CRUD + fetch + locale.
  const extraDirs = [];
  const mkTmp = (prefix) => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
    extraDirs.push(dir);
    return dir;
  };
  try {
    const originBare = mkTmp('git-rebased-origin-');
    git(originBare, ['init', '--bare', '-q']);
    git(repo, ['remote', 'add', 'origin', originBare]);
    git(repo, ['push', '-q', '-u', 'origin', 'main']);

    await vscode.commands.executeCommand('gitRebased.remotes.manage');
    await waitFor(() => tabLabels().includes('Git Remotes'), 8000, 'Git Remotes tab');
    await waitFor(() => controller.remotesPanel.isReady(), 8000, 'Git Remotes webview ready');
    let remoteSnap = manager.getSnapshot(repo);
    assert.deepEqual(
      remoteSnap.remotes.map((r) => [r.name, r.url]),
      [['origin', originBare]],
    );

    // Sidebar tree data mirrors the remotes.
    const repoNodes = controller.remotesTreeProvider.getChildren();
    assert.equal(repoNodes.length, 1);
    assert.equal(repoNodes[0].kind, 'repo');
    const remoteNodes = controller.remotesTreeProvider.getChildren(repoNodes[0]);
    assert.deepEqual(remoteNodes.map((n) => n.remote.name), ['origin']);

    // URL access checks.
    assert.equal((await manager.checkRemoteUrl(repo, originBare)).ok, true);
    const badCheck = await manager.checkRemoteUrl(repo, path.join(originBare, 'missing.git'));
    assert.equal(badCheck.ok, false);
    assert.match(badCheck.error || '', /does not appear to be a git repository/);

    // Add a second remote pointing at another bare repository and fetch immediately.
    const mirrorBare = mkTmp('git-rebased-mirror-');
    git(mirrorBare, ['init', '--bare', '-q']);
    git(repo, ['push', '-q', mirrorBare, 'main:refs/heads/main']);
    const addResult = await manager.addRemote(repo, 'aaa', mirrorBare, true);
    assert.equal(addResult.warning, undefined);
    remoteSnap = manager.getSnapshot(repo);
    assert.deepEqual(remoteSnap.remotes.map((r) => r.name), ['origin', 'aaa']);
    assert.equal(git(repo, ['remote', 'get-url', 'aaa']).trim(), mirrorBare);
    assert.equal(git(repo, ['rev-parse', '--verify', 'refs/remotes/aaa/main']).trim().length, 40);
    assert.deepEqual(
      manager.buildRemotesState().repos[0].remotes.map((r) => r.name),
      ['origin', 'aaa'],
    );

    // Edit: rename and change URL (with fetch disabled).
    await manager.editRemote(repo, 'aaa', mirrorBare, 'backup', originBare, false);
    remoteSnap = manager.getSnapshot(repo);
    assert.deepEqual(remoteSnap.remotes.map((r) => r.name), ['origin', 'backup']);
    assert.equal(git(repo, ['remote', 'get-url', 'backup']).trim(), originBare);

    // Push a new commit from a clone, then fetch origin through the sidebar tree command.
    const cloneParent = mkTmp('git-rebased-clone-');
    const clone = path.join(cloneParent, 'clone');
    git(cloneParent, ['clone', '-q', originBare, clone]);
    git(clone, ['config', 'user.email', 'other@example.com']);
    git(clone, ['config', 'user.name', 'Other User']);
    fs.writeFileSync(path.join(clone, 'remote.txt'), 'from clone\n');
    git(clone, ['add', '-A']);
    git(clone, ['commit', '-qm', 'remote update']);
    git(clone, ['push', '-q', 'origin', 'main']);
    const remoteSha = git(clone, ['rev-parse', 'HEAD']).trim();
    const beforeSha = git(repo, ['rev-parse', 'refs/remotes/origin/main']).trim();
    assert.notEqual(beforeSha, remoteSha);
    await vscode.commands.executeCommand('gitRebased.remotes.tree.fetch', {
      kind: 'remote',
      root: repo,
      repoName: path.basename(repo),
      remote: { name: 'origin', url: originBare },
    });
    await waitFor(
      () => git(repo, ['rev-parse', 'refs/remotes/origin/main']).trim() === remoteSha,
      10000,
      'fetch command to update origin/main',
    );

    // Copy Remote URL through the sidebar tree command.
    await vscode.commands.executeCommand('gitRebased.remotes.tree.copyUrl', {
      kind: 'remote',
      root: repo,
      remote: { name: 'origin', url: originBare },
    });
    assert.equal(await vscode.env.clipboard.readText(), originBare);

    // Locale switching updates the remotes dialog title.
    await vscode.workspace
      .getConfiguration('gitRebased')
      .update('language', 'zh', vscode.ConfigurationTarget.Global);
    await waitFor(() => tabLabels().includes('Git 远程仓库'), 8000, 'localized Git Remotes title');
    await vscode.workspace
      .getConfiguration('gitRebased')
      .update('language', 'auto', vscode.ConfigurationTarget.Global);
    await waitFor(() => tabLabels().includes('Git Remotes'), 8000, 'Git Remotes title restored');

    // Remove remote.
    await manager.removeRemote(repo, 'backup');
    remoteSnap = manager.getSnapshot(repo);
    assert.deepEqual(remoteSnap.remotes.map((r) => r.name), ['origin']);

    // Add Remote command opens the dialog with the add modal action.
    await vscode.commands.executeCommand('gitRebased.remotes.add', repo);
    await waitFor(() => controller.remotesPanel.isReady(), 8000, 'Git Remotes webview ready again');
    controller.remotesPanel.close();
    assert.equal(controller.remotesPanel.isOpen(), false);
    console.log('[integration] git remotes flow ok');

    // 13. Git sidebar: one-click fetch / pull / push / commit, amend, rollback, conflicts.
    await vscode.commands.executeCommand('gitRebased.openGitView');
    await waitFor(
      () => controller.gitViewProvider.isReady(),
      10000,
      'Git sidebar webview to send ready',
    );
    controller.selectGitViewRepo(repo);
    let gvState = controller.buildGitViewState();
    assert.equal(gvState.active.root, repo);
    assert.equal(gvState.active.branch, 'main');
    assert.equal(gvState.active.upstream, 'origin/main');
    assert.equal(gvState.active.hasRemotes, true);
    assert.equal(gvState.pullStrategy, 'merge');
    // main is behind origin/main by the clone's commit (fetched in the remotes stage).
    assert.equal(gvState.active.behind, 1);
    assert.equal(gvState.active.ahead, 0);

    // Fetch picks up remote state (no-op here, already fetched) and reports success.
    const fetchOutcome = await controller.gitViewFetch(repo);
    assert.equal(fetchOutcome.ok, true);
    assert.ok(fetchOutcome.successMessage);

    // Pull fast-forwards main to origin/main and brings remote.txt into the worktree.
    const pullOutcome = await controller.gitViewPull(repo, 'merge');
    assert.equal(pullOutcome.ok, true, `pull failed: ${pullOutcome.error}`);
    assert.equal(fs.readFileSync(path.join(repo, 'remote.txt'), 'utf8'), 'from clone\n');
    await waitFor(
      () => {
        const s = manager.getSnapshot(repo);
        return s && s.worktree.behind === 0 ? s : null;
      },
      10000,
      'working tree up to date after pull',
    );
    gvState = controller.buildGitViewState();
    assert.equal(gvState.active.behind, 0);

    // Selective commit: only the checked files are committed; others stay in the tree.
    fs.writeFileSync(path.join(repo, 'f.txt'), 'a\nLOCAL COMMIT\nc\n');
    fs.writeFileSync(path.join(repo, 'g.txt'), 'hello world\nG MODIFIED\n');
    fs.writeFileSync(path.join(repo, 'notes.txt'), 'untracked note\n');
    await controller.refresh('command');
    gvState = controller.buildGitViewState();
    const gvPaths = gvState.active.files.map((f) => f.path).sort();
    assert.deepEqual(gvPaths, ['f.txt', 'g.txt', 'notes.txt']);
    const beforeCount = Number(git(repo, ['rev-list', '--count', 'HEAD']).trim());
    const commitOutcome = await controller.gitViewCommit(
      repo,
      'sidebar: selective commit',
      false,
      ['f.txt', 'notes.txt'],
      false,
    );
    assert.equal(commitOutcome.ok, true, `commit failed: ${commitOutcome.error}`);
    assert.equal(commitOutcome.clearDraft, true);
    assert.equal(git(repo, ['log', '-1', '--pretty=%s']).trim(), 'sidebar: selective commit');
    assert.equal(Number(git(repo, ['rev-list', '--count', 'HEAD']).trim()), beforeCount + 1);
    const committedFiles = git(repo, ['show', '--name-only', '--pretty=format:', 'HEAD'])
      .trim()
      .split('\n')
      .filter(Boolean)
      .sort();
    assert.deepEqual(committedFiles, ['f.txt', 'notes.txt']);
    await waitFor(
      () => manager.getSnapshot(repo).worktree.files.some((f) => f.path === 'g.txt'),
      5000,
      'unselected change to remain after commit',
    );
    assert.equal(manager.getSnapshot(repo).worktree.files.length, 1);
    gvState = controller.buildGitViewState();
    assert.equal(gvState.active.ahead, 1);
    assert.equal(gvState.active.recentMessages[0], 'sidebar: selective commit');

    // Amend: replaces the last commit without changing the commit count.
    fs.writeFileSync(path.join(repo, 'f.txt'), 'a\nLOCAL AMEND\nc\n');
    const amendOutcome = await controller.gitViewCommit(
      repo,
      'sidebar: amended commit',
      true,
      ['f.txt'],
      false,
    );
    assert.equal(amendOutcome.ok, true, `amend failed: ${amendOutcome.error}`);
    assert.equal(git(repo, ['log', '-1', '--pretty=%s']).trim(), 'sidebar: amended commit');
    assert.equal(Number(git(repo, ['rev-list', '--count', 'HEAD']).trim()), beforeCount + 1);
    assert.equal(git(repo, ['log', '-1', '--pretty=%an']).trim(), 'Test User');
    const amendedFiles = git(repo, ['show', '--name-only', '--pretty=format:', 'HEAD'])
      .trim()
      .split('\n')
      .filter(Boolean)
      .sort();
    assert.deepEqual(amendedFiles, ['f.txt', 'notes.txt']);

    // Commit and Push: commits g.txt and pushes main to origin.
    const pushOutcome = await controller.gitViewCommit(
      repo,
      'sidebar: commit and push',
      false,
      ['g.txt'],
      true,
    );
    assert.equal(pushOutcome.ok, true, `commit and push failed: ${pushOutcome.error}`);
    assert.equal(git(repo, ['rev-parse', 'HEAD']).trim(), git(repo, ['rev-parse', 'origin/main']).trim());
    assert.equal(git(originBare, ['log', '-1', '--pretty=%s', 'main']).trim(), 'sidebar: commit and push');
    await waitFor(
      () => {
        const s = manager.getSnapshot(repo);
        return s && s.worktree.files.length === 0 && s.worktree.ahead === 0 ? s : null;
      },
      10000,
      'clean tree after commit and push',
    );

    // Push again after a local commit without upstream changes.
    fs.writeFileSync(path.join(repo, 'f.txt'), 'a\nPUSH ME\nc\n');
    const localCommit = await controller.gitViewCommit(repo, 'sidebar: push later', false, ['f.txt'], false);
    assert.equal(localCommit.ok, true, `commit failed: ${localCommit.error}`);
    assert.equal(controller.buildGitViewState().active.ahead, 1);
    const plainPush = await controller.gitViewPush(repo);
    assert.equal(plainPush.ok, true, `push failed: ${plainPush.error}`);
    await waitFor(
      () => controller.buildGitViewState().active.ahead === 0,
      10000,
      'ahead to reset after push',
    );
    assert.equal(git(originBare, ['log', '-1', '--pretty=%s', 'main']).trim(), 'sidebar: push later');

    // Pull strategy setting round-trips through gitRebased.pullStrategy.
    await controller.setGitViewPullStrategy('rebase');
    assert.equal(vscode.workspace.getConfiguration('gitRebased').get('pullStrategy'), 'rebase');
    assert.equal(controller.buildGitViewState().pullStrategy, 'rebase');
    await controller.setGitViewPullStrategy('merge');

    // Conflict handling: pull a conflicting remote commit surfaces conflicts and blocks commit.
    git(clone, ['fetch', '-q', 'origin']);
    git(clone, ['reset', '-q', '--hard', 'origin/main']);
    fs.writeFileSync(path.join(clone, 'f.txt'), 'a\nREMOTE CONFLICT\nc\n');
    git(clone, ['commit', '-qam', 'remote conflicting change']);
    git(clone, ['push', '-q', 'origin', 'main']);
    fs.writeFileSync(path.join(repo, 'f.txt'), 'a\nLOCAL CONFLICT\nc\n');
    const conflictCommit = await controller.gitViewCommit(
      repo,
      'sidebar: local conflicting change',
      false,
      ['f.txt'],
      false,
    );
    assert.equal(conflictCommit.ok, true, `commit failed: ${conflictCommit.error}`);
    const conflictPull = await controller.gitViewPull(repo, 'merge');
    assert.equal(conflictPull.ok, false);
    assert.match(conflictPull.error || '', /conflict/i);
    await waitFor(
      () => {
        const s = manager.getSnapshot(repo);
        return s && s.unresolved.length === 1 && s.inspection.operation.kind === 'merge';
      },
      10000,
      'pull conflict to be detected',
    );
    gvState = controller.buildGitViewState();
    assert.equal(gvState.active.conflictCount, 1);
    assert.equal(gvState.active.operation.kind, 'merge');
    const blockedCommit = await controller.gitViewCommit(repo, 'blocked', false, ['f.txt'], false);
    assert.equal(blockedCommit.ok, false);
    assert.match(blockedCommit.error || '', /conflict/i);
    // Abort the merge; the local commit stays. (The sidebar command confirms
    // with a modal dialog, which cannot be shown in the automated test host.)
    await manager.abort(repo);
    await controller.refresh('command');
    await waitFor(
      () => manager.getSnapshot(repo).inspection.operation.kind === 'none',
      10000,
      'merge operation to abort',
    );
    assert.equal(controller.buildGitViewState().active.conflictCount, 0);
    assert.equal(git(repo, ['log', '-1', '--pretty=%s']).trim(), 'sidebar: local conflicting change');
    console.log('[integration] git sidebar flow ok');

    // 14. Native integration: quick action buttons in the SCM title bar, editor title
    // bar and status bar run the same commands; the full Git view stays in the
    // extension's own sidebar container.
    const contributes = ext.packageJSON.contributes;
    assert.ok(
      contributes.views.gitRebased.some((v) => v.id === 'gitRebased.gitView'),
      'Git view should live in the Git Rebased sidebar container',
    );
    assert.ok(
      !(contributes.views.scm || []).some((v) => v.id === 'gitRebased.gitView'),
      'Git view should not be contributed to the built-in scm container',
    );
    const gitSidebarViews = contributes.views.gitRebased || [];
    const gitViewContribution = gitSidebarViews.find((v) => v.id === 'gitRebased.gitView');
    assert.notEqual(gitViewContribution?.visibility, 'collapsed');
    for (const id of [
      'gitRebased.branchesView',
      'gitRebased.conflictsView',
      'gitRebased.remotesView',
      'gitRebased.historyView',
    ]) {
      assert.equal(
        gitSidebarViews.find((v) => v.id === id)?.visibility,
        'collapsed',
        `${id} should be collapsed by default`,
      );
    }
    const gitViewTitleCommands = contributes.menus['view/title']
      .filter((menu) => menu.when === 'view == gitRebased.gitView')
      .map((menu) => menu.command);
    assert.deepEqual(
      gitViewTitleCommands,
      [
        'gitRebased.refresh',
        'gitRebased.remotes.manage',
        'gitRebased.showConflicts',
        'gitRebased.merge',
      ],
      'Git view title actions should keep refresh/popup entries and add Merge Branch',
    );
    assert.equal(gitViewTitleCommands.includes('gitRebased.openHistoryView'), false);
    assert.equal(gitViewTitleCommands.includes('gitRebased.branches.manage'), false);
    assert.ok(
      contributes.commands.some((command) => command.command === 'gitRebased.merge'),
      'missing Git merge shortcut command',
    );
    for (const id of [
      'gitRebased.quick.fetch',
      'gitRebased.quick.pull',
      'gitRebased.quick.push',
      'gitRebased.quick.commit',
    ]) {
      assert.ok(contributes.commands.some((c) => c.command === id), `missing command ${id}`);
      assert.ok(
        contributes.menus['scm/title'].some((m) => m.command === id),
        `missing scm/title entry ${id}`,
      );
      assert.ok(
        contributes.menus['editor/title'].some((m) => m.command === id),
        `missing editor/title entry ${id}`,
      );
      assert.ok(
        contributes.menus['scm/repository'].some((m) => m.command === id),
        `missing scm/repository entry ${id}`,
      );
    }
    for (const prop of ['showScmActions', 'showEditorActions', 'showStatusBarActions']) {
      assert.ok(
        contributes.configuration.properties[`gitRebased.${prop}`],
        `missing setting gitRebased.${prop}`,
      );
    }

    // Reset the repository to origin/main (left after the merge abort above).
    git(repo, ['reset', '-q', '--hard', 'origin/main']);
    await controller.refresh('command');

    // Native quick Fetch.
    await vscode.commands.executeCommand('gitRebased.quick.fetch');

    // Native quick Push publishes a local commit to the bare origin.
    fs.writeFileSync(path.join(repo, 'quick.txt'), 'quick push\n');
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-qm', 'quick native push']);
    await vscode.commands.executeCommand('gitRebased.quick.push');
    await waitFor(
      () => git(originBare, ['log', '-1', '--pretty=%s', 'main']).trim() === 'quick native push',
      10000,
      'quick push to reach origin',
    );
    assert.equal(git(repo, ['rev-parse', 'HEAD']).trim(), git(repo, ['rev-parse', 'origin/main']).trim());

    // Native quick Pull fast-forwards to a new remote commit made in the clone.
    git(clone, ['fetch', '-q', 'origin']);
    git(clone, ['reset', '-q', '--hard', 'origin/main']);
    fs.writeFileSync(path.join(clone, 'remote2.txt'), 'remote2\n');
    git(clone, ['add', '-A']);
    git(clone, ['commit', '-qm', 'quick remote pull']);
    git(clone, ['push', '-q', 'origin', 'main']);
    await vscode.commands.executeCommand('gitRebased.quick.pull');
    await waitFor(
      () => git(repo, ['log', '-1', '--pretty=%s']).trim() === 'quick remote pull',
      10000,
      'quick pull to fast-forward main',
    );
    assert.equal(fs.readFileSync(path.join(repo, 'remote2.txt'), 'utf8'), 'remote2\n');

    // Native quick Commit focuses the view and its commit message box.
    await vscode.commands.executeCommand('gitRebased.quick.commit');
    await waitFor(
      () => controller.gitViewProvider.isReady(),
      10000,
      'Git view ready after quick commit',
    );
    console.log('[integration] native quick actions ok');

    // 15. Project switcher quick pick menu and status-bar defaults.
    const props = contributes.configuration.properties;
    assert.equal(props['gitRebased.showStatusBarWidget'].default, false);
    assert.equal(props['gitRebased.showStatusBarActions'].default, false);
    assert.equal(props['gitRebased.showProjectSwitcher'].default, true);
    assert.ok(
      !contributes.viewsContainers.activitybar.some((c) => c.id === 'gitRebasedProjects'),
      'no extra activity-bar container for projects',
    );
    assert.equal(contributes.views.gitRebasedProjects, undefined);
    for (const id of ['gitRebased.projects.switch', 'gitRebased.projects.useTitleBar']) {
      assert.ok(contributes.commands.some((c) => c.command === id), `missing command ${id}`);
    }
    for (const removed of [
      'gitRebased.projects.open',
      'gitRebased.projects.openCurrent',
      'gitRebased.projects.remove',
      'gitRebased.projects.copyPath',
      'gitRebased.projects.switchWindow',
      'gitRebased.projects.newWindow',
      'gitRebased.projects.openFolder',
      'gitRebased.projects.openRecent',
    ]) {
      assert.equal(
        contributes.commands.some((c) => c.command === removed),
        false,
        `unexpected command ${removed}`,
      );
    }
    assert.ok(
      contributes.menus['editor/title'].some(
        (m) =>
          m.command === 'gitRebased.projects.switch' &&
          String(m.when).includes('showProjectSwitcher'),
      ),
      'project switcher should be in the editor title bar',
    );
    // The current workspace is recorded in both recent projects and open windows.
    const repoUri = vscode.Uri.file(repo).toString();
    const storedRecent = await controller.recentProjects.list();
    assert.equal(storedRecent[0].uri, repoUri);
    assert.equal(storedRecent[0].kind, 'folder');
    assert.ok(storedRecent[0].lastOpened > 0);
    let recent = await controller.listRecentProjects();
    const repoRecent = recent.find((p) => p.uri === repoUri);
    assert.ok(repoRecent);
    assert.equal(repoRecent.kind, 'folder');
    assert.equal(controller.currentProjectUri(), repoUri);
    const openWindows = await controller.listOpenWindows();
    const selfWindow = openWindows.find((w) => w.id === controller.openWindows.selfId);
    assert.ok(selfWindow, 'current window should be registered as open');
    assert.equal(selfWindow.uri, repoUri);
    assert.equal(selfWindow.kind, 'folder');
    assert.ok(selfWindow.name.length > 0);
    assert.equal(openWindows[0].id, controller.openWindows.selfId);
    // VS Code's own recently opened list (Welcome page Recent) feeds the history.
    const recentProbe = mkTmp('git-rebased-recent-');
    await vscode.commands.executeCommand('_workbench.addToRecentlyOpened', {
      uri: vscode.Uri.file(recentProbe),
      label: 'recent-probe',
      type: 'folder',
    });
    recent = await controller.listRecentProjects();
    const fromVSCodeRecent = recent.find(
      (p) => p.uri === vscode.Uri.file(recentProbe).toString(),
    );
    assert.ok(fromVSCodeRecent, 'VS Code recent workspace should be listed');
    assert.equal(fromVSCodeRecent.name, 'recent-probe');
    assert.equal(fromVSCodeRecent.kind, 'folder');
    await controller.recentProjects.remove(repoUri);
    assert.equal(
      (await controller.recentProjects.list()).some((p) => p.uri === repoUri),
      false,
    );
    await controller.recordCurrentProject();
    assert.equal((await controller.recentProjects.list())[0].uri, repoUri);
    // Moving editor actions to the title bar makes the project button global.
    const workbenchEditor = vscode.workspace.getConfiguration('workbench.editor');
    const previousLocation = workbenchEditor.get('editorActionsLocation');
    await vscode.commands.executeCommand('gitRebased.projects.useTitleBar');
    assert.equal(
      vscode.workspace.getConfiguration('workbench.editor').get('editorActionsLocation'),
      'titleBar',
    );
    if (previousLocation !== undefined) {
      await vscode.workspace
        .getConfiguration('workbench.editor')
        .update('editorActionsLocation', previousLocation, vscode.ConfigurationTarget.Global);
    }
    console.log('[integration] project switcher ok');

    // 16. Git history view and read-only three-pane merge review.
    git(repo, ['checkout', '-qb', 'history-feature', 'HEAD']);
    fs.writeFileSync(path.join(repo, 'merge-history.txt'), 'feature version\n');
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-qm', 'history feature change']);
    git(repo, ['checkout', '-q', 'main']);
    fs.writeFileSync(path.join(repo, 'merge-history.txt'), 'main version\n');
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-qm', 'history main change']);
    try {
      git(repo, ['merge', 'history-feature']);
    } catch {
      // Expected add/add conflict; resolved below.
    }
    fs.writeFileSync(path.join(repo, 'merge-history.txt'), 'resolved version\n');
    git(repo, ['add', '-A']);
    git(repo, [
      'commit',
      '-qm',
      'history merge commit\n\nCo-authored-by: Claude Code <noreply@anthropic.com>\nCo-authored-by: Jane Doe <jane@example.com>',
    ]);
    const mergeHash = git(repo, ['rev-parse', 'HEAD']).trim();
    await controller.refresh('command');

    const historyExt = vscode.extensions.getExtension('thinkdream.git-rebased');
    const historyContrib = historyExt.packageJSON.contributes;
    assert.ok(
      historyContrib.views.gitRebased.some((v) => v.id === 'gitRebased.historyView'),
      'history view should live in the Git Rebased sidebar container',
    );
    for (const id of [
      'gitRebased.openHistoryView',
      'gitRebased.history.refresh',
      'gitRebased.history.scrollToTop',
    ]) {
      assert.ok(historyContrib.commands.some((c) => c.command === id), `missing command ${id}`);
    }
    assert.deepEqual(
      historyContrib.menus['view/title']
        .filter((menu) => menu.when === 'view == gitRebased.historyView')
        .map((menu) => menu.command),
      ['gitRebased.history.scrollToTop', 'gitRebased.history.refresh'],
      'history view title should offer scroll-to-top and refresh icons',
    );

    const historyState = await controller.buildHistoryState(2);
    assert.equal(historyState.active.root, repo);
    assert.equal(historyState.active.commits.length, 2);
    assert.equal(historyState.active.hasMore, true);
    assert.equal(historyState.active.commits[0].hash, mergeHash);
    assert.equal(historyState.active.commits[0].subject, 'history merge commit');
    assert.equal(historyState.active.commits[0].parents.length, 2);
    assert.deepEqual(historyState.active.commits[0].coAuthors, [
      'Claude Code',
      'Jane Doe',
    ]);

    const handledFiles = await controller.loadHistoryCommitFiles(repo, mergeHash);
    assert.deepEqual(
      handledFiles.map((file) => [file.path, file.status]),
      [['merge-history.txt', 'modified']],
    );

    const reviewInit = await controller.manager.buildHistoryMergeReviewInit(
      repo,
      mergeHash,
      'merge-history.txt',
    );
    assert.equal(reviewInit.mode, 'review');
    assert.equal(reviewInit.review.shortHash, mergeHash.slice(0, 7));
    assert.equal(reviewInit.leftText, 'main version');
    assert.equal(reviewInit.rightText, 'feature version');
    assert.equal(reviewInit.baseText, 'resolved version');

    await vscode.commands.executeCommand('gitRebased.openHistoryView');
    await waitFor(
      () => controller.historyViewProvider.isReady(),
      10000,
      'Git history webview to send ready',
    );
    await vscode.commands.executeCommand('gitRebased.history.scrollToTop');
    await controller.openHistoryMergeReview(repo, mergeHash, 'merge-history.txt');
    await waitFor(
      () => controller.historyReviewPanels.isReady(repo, mergeHash, 'merge-history.txt'),
      10000,
      'merge review webview to send ready',
    );
    assert.equal(controller.historyReviewPanels.isOpen(repo, mergeHash, 'merge-history.txt'), true);
    controller.historyReviewPanels.close(repo, mergeHash, 'merge-history.txt');
    assert.equal(controller.historyReviewPanels.isOpen(repo, mergeHash, 'merge-history.txt'), false);
    // Normal commits expose changed files and open in the system two-pane diff.
    const parentHash = git(repo, ['rev-parse', 'HEAD^1']).trim();
    const normalFiles = await controller.loadHistoryCommitFiles(repo, parentHash);
    assert.deepEqual(
      normalFiles.map((file) => [file.path, file.status]),
      [['merge-history.txt', 'added']],
    );
    const tabsBeforeNormalDiff = new Set(tabLabels());
    await controller.openHistoryCommitDiff(
      repo,
      parentHash,
      'merge-history.txt',
      undefined,
      'added',
    );
    await waitFor(
      () =>
        tabLabels().some(
          (label) => label.includes('merge-history.txt') && !tabsBeforeNormalDiff.has(label),
        ),
      5000,
      'native two-pane diff for normal commit',
    );
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');

    // Native Git history diff: a git: diff opened from a merge commit node can jump to three-pane review.
    const diffPath = path.join(repo, 'merge-history.txt');
    const gitUriFor = (ref) =>
      vscode.Uri.file(diffPath).with({
        scheme: 'git',
        query: JSON.stringify({ path: diffPath, ref }),
      });
    await vscode.commands.executeCommand(
      'vscode.diff',
      gitUriFor(parentHash),
      gitUriFor(mergeHash),
      'Merge history diff',
    );
    await waitFor(
      async () =>
        (await controller.activeNativeMergeTargets()).some(
          (target) =>
            target.root === repo &&
            target.commit === mergeHash &&
            target.path === 'merge-history.txt',
        ),
      5000,
      'native Git merge diff detection',
    );
    assert.ok(
      historyContrib.menus['editor/title'].some(
        (menu) =>
          menu.command === 'gitRebased.history.reviewNativeMerge' &&
          String(menu.when).includes('nativeMergeReviewAvailable'),
      ),
      'merge review editor title action should be contributed',
    );
    await vscode.commands.executeCommand('gitRebased.history.reviewNativeMerge');
    await waitFor(
      () => controller.historyReviewPanels.isReady(repo, mergeHash, 'merge-history.txt'),
      10000,
      'native merge review webview to send ready',
    );
    assert.equal(controller.historyReviewPanels.isOpen(repo, mergeHash, 'merge-history.txt'), true);
    controller.historyReviewPanels.close(repo, mergeHash, 'merge-history.txt');
    console.log('[integration] git history flow ok');

    // 17. Branch management sidebar view: local/remote lists, checkout, conflict prompt.
    git(repo, ['checkout', '-q', 'main']);
    await controller.refresh('command');
    git(repo, ['branch', 'local-switch']);
    git(clone, ['fetch', '-q', 'origin']);
    git(clone, ['checkout', '-q', '-b', 'remote-switch', 'origin/main']);
    fs.writeFileSync(path.join(clone, 'remote-switch.txt'), 'remote branch\n');
    git(clone, ['add', '-A']);
    git(clone, ['commit', '-qm', 'remote switch branch']);
    git(clone, ['push', '-q', 'origin', 'remote-switch']);
    await controller.gitViewFetch(repo);
    await controller.refresh('command');

    assert.ok(
      historyContrib.commands.some((c) => c.command === 'gitRebased.branches.manage'),
      'missing branches dialog command',
    );
    assert.ok(
      historyContrib.commands.some((c) => c.command === 'gitRebased.branches.create'),
      'missing branches create command',
    );
    assert.ok(
      historyContrib.commands.some((c) => c.command === 'gitRebased.branches.filter'),
      'missing branches filter command',
    );
    assert.deepEqual(
      historyContrib.menus['view/title']
        .filter((menu) => menu.when === 'view == gitRebased.branchesView')
        .map((menu) => menu.command),
      [
        'gitRebased.branches.create',
        'gitRebased.branches.filter',
        'gitRebased.branches.refresh',
      ],
      'branches view title should offer new branch, search and refresh icons',
    );
    await vscode.commands.executeCommand('gitRebased.branches.manage');
    await waitFor(
      () => controller.branchesViewProvider.isReady(),
      10000,
      'Git Branches dialog webview ready',
    );
    await vscode.commands.executeCommand('gitRebased.branches.filter');
    let branchesState = await controller.buildBranchesState();
    assert.equal(branchesState.active.root, repo);
    assert.equal(branchesState.active.currentBranch, 'main');
    assert.ok(
      branchesState.active.local.some((branch) => branch.name === 'main' && branch.current),
      'current branch should be listed as local branch',
    );
    assert.ok(
      branchesState.active.local.some(
        (branch) => branch.name === 'local-switch' && !branch.current,
      ),
      'local branch should be listed',
    );
    const remoteSwitch = branchesState.active.remote.find(
      (branch) => branch.displayName === 'origin/remote-switch',
    );
    assert.ok(remoteSwitch, 'remote branch should be listed');
    assert.equal(remoteSwitch.localExists, false);

    const localOutcome = await controller.branchCheckout(
      repo,
      { kind: 'local', name: 'local-switch' },
      'direct',
    );
    assert.equal(localOutcome.status, 'ok');
    assert.equal(localOutcome.branch, 'local-switch');
    assert.equal(git(repo, ['symbolic-ref', '--short', 'HEAD']).trim(), 'local-switch');

    const remoteOutcome = await controller.branchCheckout(
      repo,
      { kind: 'remote', remote: 'origin', branch: 'remote-switch' },
      'direct',
    );
    assert.equal(remoteOutcome.status, 'ok');
    assert.equal(remoteOutcome.branch, 'remote-switch');
    assert.equal(remoteOutcome.createdTracking, true);
    assert.equal(git(repo, ['symbolic-ref', '--short', 'HEAD']).trim(), 'remote-switch');
    assert.equal(
      git(repo, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']).trim(),
      'origin/remote-switch',
    );

    const backOutcome = await controller.branchCheckout(
      repo,
      { kind: 'local', name: 'main' },
      'direct',
    );
    assert.equal(backOutcome.status, 'ok');
    await controller.performCreateBranch(repo, 'created-branch');
    assert.equal(git(repo, ['symbolic-ref', '--short', 'HEAD']).trim(), 'created-branch');
    branchesState = await controller.buildBranchesState();
    assert.ok(
      branchesState.active.local.some(
        (branch) => branch.name === 'created-branch' && branch.current,
      ),
      'new branch should be created and checked out',
    );
    git(repo, ['checkout', '-q', 'main']);
    await controller.refresh('command');
    fs.writeFileSync(path.join(repo, 'branch-conflict.txt'), 'base\n');
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-qm', 'branch base']);
    git(repo, ['branch', 'branch-target']);
    fs.writeFileSync(path.join(repo, 'branch-conflict.txt'), 'main version\n');
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-qm', 'main branch change']);
    fs.writeFileSync(path.join(repo, 'branch-conflict.txt'), 'dirty change\n');
    await controller.refresh('command');

    const conflictOutcome = await controller.branchCheckout(
      repo,
      { kind: 'local', name: 'branch-target' },
      'direct',
    );
    assert.equal(conflictOutcome.status, 'conflict');
    assert.deepEqual(conflictOutcome.conflicts, ['branch-conflict.txt']);
    assert.equal(git(repo, ['symbolic-ref', '--short', 'HEAD']).trim(), 'main');

    const forceOutcome = await controller.branchCheckout(
      repo,
      { kind: 'local', name: 'branch-target' },
      'force',
    );
    assert.equal(forceOutcome.status, 'ok');
    assert.equal(git(repo, ['symbolic-ref', '--short', 'HEAD']).trim(), 'branch-target');
    assert.equal(
      fs.readFileSync(path.join(repo, 'branch-conflict.txt'), 'utf8'),
      'base\n',
    );
    branchesState = await controller.buildBranchesState();
    assert.equal(branchesState.active.currentBranch, 'branch-target');

    // Merge shortcut: clean merge, up-to-date result and conflict dialog handoff.
    git(repo, ['checkout', '-q', 'main']);
    git(repo, ['checkout', '-q', '-b', 'merge-feature']);
    fs.writeFileSync(path.join(repo, 'merge-feature.txt'), 'feature\n');
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-qm', 'merge shortcut feature']);
    git(repo, ['checkout', '-q', 'main']);
    fs.writeFileSync(path.join(repo, 'main-merge.txt'), 'main\n');
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-qm', 'merge shortcut main']);
    await controller.refresh('command');
    await controller.performMerge(repo, 'refs/heads/merge-feature', 'merge-feature');
    assert.equal(
      fs.readFileSync(path.join(repo, 'merge-feature.txt'), 'utf8'),
      'feature\n',
    );
    assert.equal(
      git(repo, ['rev-list', '--parents', '-n', '1', 'HEAD']).trim().split(' ').length,
      3,
    );
    await controller.performMerge(repo, 'refs/heads/merge-feature', 'merge-feature');
    assert.equal(
      git(repo, ['rev-list', '--parents', '-n', '1', 'HEAD']).trim().split(' ').length,
      3,
    );

    git(repo, ['checkout', '-q', '-b', 'merge-conflict']);
    fs.writeFileSync(path.join(repo, 'merge-conflict.txt'), 'feature\n');
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-qm', 'merge conflict feature']);
    git(repo, ['checkout', '-q', 'main']);
    fs.writeFileSync(path.join(repo, 'merge-conflict.txt'), 'main\n');
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-qm', 'merge conflict main']);
    await controller.refresh('command');
    controller.conflictsPanels.close(repo, false);
    await controller.performMerge(repo, 'refs/heads/merge-conflict', 'merge-conflict');
    await waitFor(
      () => controller.conflictsPanels.isReady(repo),
      10000,
      'Conflicts webview to open after merge conflict',
    );
    const mergeSnap = manager.getSnapshot(repo);
    assert.equal(mergeSnap.inspection.operation.kind, 'merge');
    assert.ok(
      mergeSnap.unresolved.some((file) => file.path === 'merge-conflict.txt'),
      'conflicting merge file should be listed',
    );
    controller.conflictsPanels.close(repo, false);
    git(repo, ['merge', '--abort']);
    await controller.refresh('command');
    await waitFor(
      () => manager.getSnapshot(repo).inspection.operation.kind === 'none',
      5000,
      'merge abort cleanup',
    );
    console.log('[integration] branches flow ok');
  } finally {
    for (const dir of extraDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  console.log('[integration] ALL PASSED');
}

module.exports = { run };

import assert from 'node:assert/strict';
import {
  gitViewFixture,
  gitViewConflictFixture,
  gitViewOperationFixture,
  gitViewCleanFixture,
  gitViewNoRemoteFixture,
  gitViewNoRepoFixture,
  gitViewFile,
} from './fixtures.mjs';

export async function runGitViewTests({ test, openHarness, send, posted, clearPosted }) {
  const GITVIEW_SIZE = { width: 380, height: 860 };
  const initGitView = (page, state, locale = 'en') =>
    send(page, { type: 'init', locale, state });

  await test('gitview: renders header, quick actions, groups and composer', async () => {
    const { browser, page, errors } = await openHarness('gitview', GITVIEW_SIZE);
    await initGitView(page, gitViewFixture());
    assert.equal(await page.locator('.gv-repo-name').innerText(), 'demo');
    assert.equal(await page.locator('.gv-branch-name').innerText(), 'feature/git-sidebar');
    assert.equal(await page.locator('.gv-upstream').innerText(), 'origin/feature/git-sidebar');
    assert.equal(await page.locator('.gv-track-chip.ahead').innerText(), '2');
    assert.equal(await page.locator('.gv-track-chip.behind').innerText(), '1');
    assert.deepEqual(await page.locator('.gv-quick-label').allInnerTexts(), ['Fetch', 'Pull', 'Push', 'Remotes']);
    assert.equal(await page.locator('#gv-fetch').isDisabled(), false);
    assert.equal(await page.locator('#gv-pull').isDisabled(), false);
    assert.equal(await page.locator('#gv-push').isDisabled(), false);
    assert.match(await page.locator('#gv-pull').getAttribute('title'), /Pull changes \(Merge\)/);
    const groups = await page.locator('.gv-group-row').allInnerTexts();
    assert.equal(groups.length, 2);
    assert.match(groups[0], /Changes\s+5 files/);
    assert.match(groups[1], /Unversioned Files\s+2 files/);
    assert.equal(await page.locator('.gv-row[data-path="src/app.ts"]').count(), 1);
    assert.equal(await page.locator('.gv-row[data-path="notes/todo.md"]').count(), 1);
    assert.equal(await page.locator('#gv-group-changes').isChecked(), true);
    assert.equal(await page.locator('#gv-group-unversioned').isChecked(), true);
    // Files are indented one level below the Changes and Unversioned Files headers.
    const changesGroupCheck = await page.locator('#gv-group-changes').boundingBox();
    const unversionedGroupCheck = await page.locator('#gv-group-unversioned').boundingBox();
    const changedFileCheck = await page
      .locator('.file-row[data-path="src/app.ts"] .gv-check')
      .boundingBox();
    const untrackedFileCheck = await page
      .locator('.file-row[data-path="notes/todo.md"] .gv-check')
      .boundingBox();
    assert.ok(changesGroupCheck && changedFileCheck && unversionedGroupCheck && untrackedFileCheck);
    assert.ok(
      changedFileCheck.x > changesGroupCheck.x + 8,
      'Changes files should be indented under the Changes header',
    );
    assert.ok(
      untrackedFileCheck.x > unversionedGroupCheck.x + 8,
      'Unversioned files should be indented under the Unversioned Files header',
    );
    assert.equal(await page.locator('#gv-message').getAttribute('placeholder'), 'Commit Message');
    assert.equal(await page.locator('#gv-commit').isDisabled(), true);
    assert.equal(await page.locator('#gv-commit-push').isDisabled(), true);
    assert.equal(await page.locator('#gv-amend').isDisabled(), false);
    assert.equal(await page.locator('#gv-rollback').isDisabled(), true);
    assert.equal(await page.locator('#gv-diff').isDisabled(), true);
    await page.locator('#gv-message').fill('feat: sidebar');
    assert.equal(await page.locator('#gv-commit').isDisabled(), false);
    assert.equal(await page.locator('#gv-commit-push').isDisabled(), false);
    // Host "focusComposer" message focuses the commit message box (native quick Commit button).
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
    });
    await send(page, { type: 'focusComposer' });
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'gv-message');
    const caret = await page.evaluate(() => {
      const el = document.activeElement;
      return el instanceof HTMLTextAreaElement ? [el.selectionStart, el.selectionEnd] : null;
    });
    assert.deepEqual(caret, ['feat: sidebar'.length, 'feat: sidebar'.length]);
    assert.equal(errors.length, 0);
    await browser.close();
  });

  await test('gitview: quick actions post requests, show pending state and handle results', async () => {
    const { browser, page } = await openHarness('gitview', GITVIEW_SIZE);
    await initGitView(page, gitViewFixture());
    await clearPosted(page);
    await page.locator('#gv-fetch').click();
    let msgs = await posted(page);
    assert.deepEqual(msgs, [{ type: 'fetch', repoRoot: '/Users/idea/IdeaProjects/demo', requestId: 1 }]);
    assert.equal(await page.locator('.gv-busy-text').innerText(), 'Fetching...');
    assert.equal(await page.locator('.gv-header-spinner').count(), 1);
    assert.equal(await page.locator('#gv-fetch').isDisabled(), true);
    assert.equal(await page.locator('#gv-pull').isDisabled(), true);
    assert.equal(await page.locator('#gv-commit').isDisabled(), true);
    assert.equal(await page.locator('#gv-message').isDisabled(), true);
    await send(page, {
      type: 'operationResult',
      requestId: 1,
      ok: true,
      successMessage: 'Fetched changes from all remotes.',
      state: gitViewFixture(),
    });
    assert.equal(await page.locator('.gv-busy-text').count(), 0);
    assert.match(await page.locator('.toast-success').innerText(), /Fetched changes from all remotes/);
    assert.equal(await page.locator('#gv-fetch').isDisabled(), false);

    await clearPosted(page);
    await page.locator('#gv-pull').click();
    msgs = await posted(page);
    assert.deepEqual(msgs, [
      { type: 'pull', repoRoot: '/Users/idea/IdeaProjects/demo', requestId: 2, strategy: 'merge' },
    ]);
    assert.equal(await page.locator('.gv-busy-text').innerText(), 'Pulling...');
    await send(page, {
      type: 'operationResult',
      requestId: 2,
      ok: true,
      successMessage: 'Pulled changes.',
      state: gitViewFixture(),
    });
    assert.equal(await page.locator('.toast-success').count(), 2);
    assert.match(await page.locator('.toast-success').last().innerText(), /Pulled changes/);

    await clearPosted(page);
    await page.locator('#gv-push').click();
    msgs = await posted(page);
    assert.deepEqual(msgs, [{ type: 'push', repoRoot: '/Users/idea/IdeaProjects/demo', requestId: 3 }]);
    await send(page, {
      type: 'operationResult',
      requestId: 3,
      ok: false,
      error: 'Could not push: rejected',
      state: gitViewFixture(),
    });
    assert.equal(await page.locator('.gv-busy-text').count(), 0);
    assert.match(await page.locator('.toast-error').innerText(), /rejected/);

    await page.locator('#gv-fetch').click();
    await send(page, {
      type: 'operationResult',
      requestId: 4,
      ok: false,
      warning: 'Something to check',
      state: gitViewFixture(),
    });
    assert.match(await page.locator('.toast-warning').innerText(), /Something to check/);
    await page.locator('#gv-fetch').click();
    await send(page, {
      type: 'operationResult',
      requestId: 5,
      ok: false,
      canceled: true,
      error: 'ignored when canceled',
      state: gitViewFixture(),
    });
    assert.equal(await page.locator('.toast-error', { hasText: 'ignored when canceled' }).count(), 0);

    await clearPosted(page);
    await page.locator('#gv-remotes').click();
    assert.deepEqual(await posted(page), [{ type: 'manageRemotes' }]);
    await page.locator('#gv-refresh').click();
    assert.deepEqual(await posted(page), [{ type: 'manageRemotes' }, { type: 'refresh' }]);
    await browser.close();
  });

  await test('gitview: selective commit, commit and push, amend, history and drafts', async () => {
    const { browser, page } = await openHarness('gitview', GITVIEW_SIZE);
    await initGitView(page, gitViewFixture());
    await page.locator('#gv-check-modified-src_utils_format_ts').uncheck();
    assert.equal(await page.locator('#gv-group-changes').evaluate((el) => el.indeterminate), true);
    assert.equal(await page.locator('#gv-group-changes').isChecked(), false);
    await page.locator('#gv-message').fill('feat: sidebar quick actions');
    const stored = await page.evaluate(() => window.__state);
    const draft = stored.drafts['/Users/idea/IdeaProjects/demo'];
    assert.equal(draft.message, 'feat: sidebar quick actions');
    assert.deepEqual(draft.unchecked, ['src/utils/format.ts']);
    assert.equal(await page.locator('.gv-row.selected').getAttribute('data-path'), 'src/utils/format.ts');
    await clearPosted(page);
    await page.locator('#gv-commit').click();
    let msgs = await posted(page);
    assert.equal(msgs.length, 1);
    assert.equal(msgs[0].type, 'commit');
    assert.equal(msgs[0].requestId, 1);
    assert.equal(msgs[0].message, 'feat: sidebar quick actions');
    assert.equal(msgs[0].amend, false);
    assert.equal(msgs[0].push, false);
    assert.deepEqual(msgs[0].paths, [
      'src/app.ts',
      'test/app.test.ts',
      'legacy/old-config.ts',
      'src/ui/new-name.ts',
      'notes/todo.md',
      'scratch.txt',
    ]);
    assert.equal(await page.locator('.gv-busy-text').innerText(), 'Committing...');
    const afterCommit = gitViewFixture();
    afterCommit.active.files = [gitViewFile('notes/todo.md', 'untracked')];
    afterCommit.active.ahead = 3;
    await send(page, {
      type: 'operationResult',
      requestId: 1,
      ok: true,
      successMessage: 'Committed a1b2c3d.',
      clearDraft: true,
      state: afterCommit,
    });
    assert.equal(await page.locator('#gv-message').inputValue(), '');
    assert.match(await page.locator('.toast-success').innerText(), /Committed a1b2c3d/);
    await page.evaluate(() => {
      window.__state = undefined;
    });

    await initGitView(page, gitViewFixture());
    await page.locator('#gv-message').fill('feat: push me');
    await clearPosted(page);
    await page.locator('#gv-commit-push').click();
    msgs = await posted(page);
    assert.equal(msgs.length, 1);
    assert.equal(msgs[0].type, 'commit');
    assert.equal(msgs[0].push, true);
    assert.equal(msgs[0].amend, false);
    await send(page, {
      type: 'operationResult',
      requestId: 2,
      ok: true,
      clearDraft: true,
      state: gitViewFixture(),
    });

    await page.locator('#gv-amend').check();
    assert.equal(
      await page.locator('#gv-message').inputValue(),
      'feature: add sidebar quick actions\n\nAdd fetch, pull and push buttons.',
    );
    assert.equal(await page.locator('.gv-amend-hash').innerText(), 'a1b2c3d');
    await clearPosted(page);
    await page.locator('#gv-commit').click();
    msgs = await posted(page);
    assert.equal(msgs[0].amend, true);
    assert.match(msgs[0].message, /feature: add sidebar quick actions/);
    await send(page, {
      type: 'operationResult',
      requestId: 3,
      ok: false,
      canceled: true,
      state: gitViewFixture(),
    });
    assert.equal(await page.locator('#gv-amend').isChecked(), true);
    assert.match(await page.locator('#gv-message').inputValue(), /Add fetch, pull and push buttons/);
    await page.locator('#gv-amend').uncheck();
    assert.equal(await page.locator('#gv-message').inputValue(), '');

    await page.locator('#gv-history').click();
    const historyItems = await page.locator('.popover .menu-item').allInnerTexts();
    assert.equal(historyItems.length, 3);
    assert.match(historyItems[1], /fix: keep draft state per repository/);
    await page.locator('.popover .menu-item').nth(1).click();
    assert.equal(await page.locator('#gv-message').inputValue(), 'fix: keep draft state per repository');
    assert.equal(await page.locator('.popover').count(), 0);
    const emptyHistory = gitViewFixture();
    emptyHistory.active.recentMessages = [];
    await send(page, { type: 'update', state: emptyHistory });
    await page.locator('#gv-history').click();
    assert.equal(await page.locator('.popover .menu-item').first().isDisabled(), true);
    assert.match(
      await page.locator('.popover .menu-item').first().innerText(),
      /No recent commit messages/,
    );
    await browser.close();
  });

  await test('gitview: file selection, toolbar actions, context menu and groups', async () => {
    const { browser, page } = await openHarness('gitview', GITVIEW_SIZE);
    await initGitView(page, gitViewFixture());
    await clearPosted(page);
    await page.locator('.gv-row[data-path="src/utils/format.ts"]').click();
    assert.equal(await page.locator('.gv-row.selected').getAttribute('data-path'), 'src/utils/format.ts');
    assert.equal(await page.locator('#gv-diff').isDisabled(), false);
    assert.equal(await page.locator('#gv-rollback').isDisabled(), false);
    assert.deepEqual(await posted(page), [
      { type: 'showDiff', repoRoot: '/Users/idea/IdeaProjects/demo', path: 'src/utils/format.ts' },
    ]);
    await clearPosted(page);
    await page.locator('#gv-diff').click();
    assert.deepEqual(await posted(page), [
      { type: 'showDiff', repoRoot: '/Users/idea/IdeaProjects/demo', path: 'src/utils/format.ts' },
    ]);
    await clearPosted(page);
    await page.locator('#gv-rollback').click();
    assert.deepEqual(await posted(page), [
      { type: 'rollback', repoRoot: '/Users/idea/IdeaProjects/demo', paths: ['src/utils/format.ts'] },
    ]);
    await clearPosted(page);
    await page.locator('.gv-row[data-path="src/app.ts"]').dblclick();
    assert.deepEqual(await posted(page), [
      { type: 'showDiff', repoRoot: '/Users/idea/IdeaProjects/demo', path: 'src/app.ts' },
    ]);
    await page.locator('.gv-row[data-path="notes/todo.md"]').click({ button: 'right' });
    assert.deepEqual(await page.locator('.popover .menu-item .menu-label').allInnerTexts(), [
      'Show Diff',
      'Open File',
      'Roll Back Changes...',
    ]);
    await page.locator('.popover .menu-item').nth(1).click();
    assert.deepEqual(await posted(page).then((m) => m.slice(-1)), [
      { type: 'openFile', repoRoot: '/Users/idea/IdeaProjects/demo', path: 'notes/todo.md' },
    ]);
    await page.locator('.gv-row[data-path="notes/todo.md"]').click({ button: 'right' });
    await page.locator('.popover .menu-item').nth(2).click();
    assert.deepEqual(await posted(page).then((m) => m.slice(-1)), [
      { type: 'rollback', repoRoot: '/Users/idea/IdeaProjects/demo', paths: ['notes/todo.md'] },
    ]);

    await page.locator('#gv-group-changes').uncheck();
    for (const path of [
      'src/app.ts',
      'src/utils/format.ts',
      'test/app.test.ts',
      'legacy/old-config.ts',
      'src/ui/new-name.ts',
    ]) {
      assert.equal(
        await page.locator(`.gv-row[data-path="${path}"] .gv-check`).isChecked(),
        false,
        `expected ${path} unchecked`,
      );
    }
    assert.equal(await page.locator('.gv-row[data-path="notes/todo.md"] .gv-check').isChecked(), true);
    assert.equal(await page.locator('#gv-group-unversioned').isChecked(), true);
    await page.locator('.gv-row[data-path="src/app.ts"] .gv-check').check();
    assert.equal(await page.locator('#gv-group-changes').evaluate((el) => el.indeterminate), true);
    await page.locator('#gv-group-changes').check();
    assert.equal(await page.locator('#gv-group-changes').isChecked(), true);
    assert.equal(await page.locator('#gv-group-changes').evaluate((el) => el.indeterminate), false);
    assert.equal(await page.locator('.gv-row[data-path="src/utils/format.ts"] .gv-check').isChecked(), true);

    await page.locator('#gv-collapse').click();
    assert.equal(await page.locator('.gv-row').count(), 0);
    assert.equal(await page.locator('.gv-group-row').count(), 2);
    assert.equal(await page.locator('.gv-group-chevron').first().getAttribute('aria-expanded'), 'false');
    await page.locator('#gv-expand').click();
    assert.equal(await page.locator('.gv-row').count(), 7);
    const unversionedChevron = page.locator('.gv-group-row').nth(1).locator('.gv-group-chevron');
    await unversionedChevron.click();
    assert.equal(await page.locator('.gv-row[data-path="notes/todo.md"]').count(), 0);
    assert.equal(await page.locator('.gv-row[data-path="src/app.ts"]').count(), 1);
    await browser.close();
  });

  await test('gitview: display mode switches between flat list and file tree', async () => {
    const { browser, page, errors } = await openHarness('gitview', GITVIEW_SIZE);
    await initGitView(page, gitViewFixture());

    // Default is a flat list.
    assert.equal(await page.locator('#gv-view-flat').getAttribute('aria-pressed'), 'true');
    assert.equal(
      await page.locator('#gv-view-flat').evaluate((el) => el.classList.contains('toggle-active')),
      true,
    );
    assert.equal(await page.locator('#gv-view-tree').getAttribute('aria-pressed'), 'false');
    assert.match(await page.locator('#gv-view-tree').getAttribute('title'), /Show changes as a file tree/);
    assert.equal(await page.locator('.folder-row').count(), 0);
    assert.equal(await page.locator('.gv-file-dir').count(), 7);

    // Switch to file tree mode.
    await page.locator('#gv-view-tree').click();
    assert.equal(await page.locator('#gv-view-tree').getAttribute('aria-pressed'), 'true');
    assert.equal(
      await page.locator('#gv-view-tree').evaluate((el) => el.classList.contains('toggle-active')),
      true,
    );
    assert.equal(await page.locator('#gv-view-flat').getAttribute('aria-pressed'), 'false');
    assert.equal(await page.evaluate(() => window.__state.viewMode), 'tree');
    const treeGroupCheck = await page.locator('#gv-group-changes').boundingBox();
    const treeFolderCheck = await page
      .locator('.folder-row[data-group="changes"] .gv-check')
      .first()
      .boundingBox();
    assert.ok(treeGroupCheck && treeFolderCheck);
    assert.ok(
      treeFolderCheck.x > treeGroupCheck.x + 8,
      'Tree folders should be indented under the Changes header',
    );
    assert.equal(await page.locator('.gv-file-dir').count(), 0);
    assert.deepEqual(
      await page.locator('.folder-row').evaluateAll((els) =>
        els.map((el) => [
          el.dataset.group,
          el.dataset.dir,
          el.dataset.depth,
          el.querySelector('.gv-folder-name')?.textContent,
        ]),
      ),
      [
        ['changes', 'legacy', '0', 'legacy'],
        ['changes', 'src', '0', 'src'],
        ['changes', 'src/ui', '1', 'ui'],
        ['changes', 'src/utils', '1', 'utils'],
        ['changes', 'test', '0', 'test'],
        ['unversioned', 'notes', '0', 'notes'],
      ],
    );
    assert.deepEqual(
      await page.locator('.file-row').evaluateAll((els) =>
        els.map((el) => [el.dataset.path, el.dataset.depth]),
      ),
      [
        ['legacy/old-config.ts', '1'],
        ['src/ui/new-name.ts', '2'],
        ['src/utils/format.ts', '2'],
        ['src/app.ts', '1'],
        ['test/app.test.ts', '1'],
        ['notes/todo.md', '1'],
        ['scratch.txt', '0'],
      ],
    );

    // Folder checkboxes toggle every file underneath with indeterminate state.
    const changesSrc = page.locator('.folder-row[data-group="changes"][data-dir="src"]');
    assert.equal(await changesSrc.locator('.gv-check').isChecked(), true);
    await changesSrc.locator('.gv-check').uncheck();
    for (const path of ['src/app.ts', 'src/utils/format.ts', 'src/ui/new-name.ts']) {
      assert.equal(
        await page.locator(`.file-row[data-path="${path}"] .gv-check`).isChecked(),
        false,
        `expected ${path} unchecked`,
      );
    }
    assert.equal(await page.locator('#gv-group-changes').evaluate((el) => el.indeterminate), true);
    assert.equal(
      await page.locator('.folder-row[data-dir="src/utils"] .gv-check').isChecked(),
      false,
    );
    await page.locator('.folder-row[data-dir="src/utils"] .gv-check').check();
    assert.equal(
      await page.locator('.file-row[data-path="src/utils/format.ts"] .gv-check').isChecked(),
      true,
    );
    assert.equal(
      await page.locator('.file-row[data-path="src/app.ts"] .gv-check').isChecked(),
      false,
    );
    assert.equal(
      await changesSrc.locator('.gv-check').evaluate((el) => el.indeterminate),
      true,
    );
    await changesSrc.locator('.gv-check').check();
    assert.equal(await page.locator('#gv-group-changes').isChecked(), true);

    // Selecting a file still works in tree mode, and folders collapse independently.
    await page.locator('.file-row[data-path="src/utils/format.ts"]').click();
    assert.equal(
      await page.locator('.file-row.selected').getAttribute('data-path'),
      'src/utils/format.ts',
    );
    await changesSrc.locator('.gv-folder-name').click();
    assert.equal(
      await page
        .locator('.folder-row[data-dir="src"][data-group="changes"] .gv-folder-chevron')
        .getAttribute('aria-expanded'),
      'false',
    );
    assert.equal(await page.locator('.file-row[data-path="src/app.ts"]').count(), 0);
    assert.equal(await page.locator('.file-row[data-path="legacy/old-config.ts"]').count(), 1);
    assert.deepEqual(
      await page.evaluate(() => window.__state.drafts['/Users/idea/IdeaProjects/demo'].collapsedDirs),
      ['changes:src'],
    );
    await page
      .locator('.folder-row[data-dir="src"][data-group="changes"] .gv-folder-chevron')
      .click();
    assert.equal(await page.locator('.file-row[data-path="src/app.ts"]').count(), 1);
    await page.locator('.folder-row[data-dir="src/utils"]').click();
    assert.equal(await page.locator('.file-row[data-path="src/utils/format.ts"]').count(), 0);
    assert.equal(await page.locator('.file-row[data-path="src/app.ts"]').count(), 1);

    // Collapse All / Expand All also reset folder collapse state.
    await page.locator('#gv-collapse').click();
    assert.equal(await page.locator('.folder-row').count(), 0);
    assert.equal(await page.locator('.file-row').count(), 0);
    await page.locator('#gv-expand').click();
    assert.equal(await page.locator('.file-row[data-path="src/utils/format.ts"]').count(), 1);
    assert.deepEqual(
      await page.evaluate(() => window.__state.drafts['/Users/idea/IdeaProjects/demo'].collapsedDirs),
      [],
    );

    // Switch back to flat list.
    await page.locator('#gv-view-flat').click();
    assert.equal(await page.locator('.folder-row').count(), 0);
    assert.equal(await page.locator('.gv-file-dir').count(), 7);
    assert.equal(await page.evaluate(() => window.__state.viewMode), 'flat');
    assert.deepEqual(
      await page.locator('.file-row').evaluateAll((els) => els.map((el) => el.dataset.path)),
      [
        'src/app.ts',
        'src/utils/format.ts',
        'test/app.test.ts',
        'legacy/old-config.ts',
        'src/ui/new-name.ts',
        'notes/todo.md',
        'scratch.txt',
      ],
    );

    // Conflicted files also render as a tree under Merge Conflicts.
    await page.locator('#gv-view-tree').click();
    await initGitView(page, gitViewConflictFixture());
    assert.deepEqual(
      await page.locator('.folder-row').evaluateAll((els) =>
        els.map((el) => [el.dataset.group, el.dataset.dir, el.querySelector('.gv-check') !== null]),
      ),
      [
        ['conflicts', 'docs', false],
        ['conflicts', 'src', false],
        ['conflicts', 'src/core', false],
        ['changes', 'src', true],
        ['unversioned', 'notes', true],
      ],
    );
    assert.equal(
      await page.locator('.folder-row[data-group="conflicts"][data-dir="src"] .gv-check').count(),
      0,
    );
    const lockedFolder = page.locator('.folder-row[data-group="changes"][data-dir="src"] .gv-check');
    assert.equal(await lockedFolder.isDisabled(), true);
    assert.equal(await lockedFolder.isChecked(), true);
    assert.equal(
      await page.locator('.folder-row[data-group="unversioned"][data-dir="notes"] .gv-check').isDisabled(),
      true,
    );
    await clearPosted(page);
    await page.locator('.file-row[data-path="docs/guide.md"]').click();
    assert.deepEqual(await posted(page), [
      {
        type: 'resolveFile',
        repoRoot: '/Users/idea/IdeaProjects/demo',
        path: 'docs/guide.md',
      },
    ]);

    // Localized labels for the mode toggle.
    await send(page, { type: 'locale', locale: 'zh' });
    assert.equal(await page.locator('#gv-view-tree').getAttribute('aria-label'), '文件树');
    assert.match(await page.locator('#gv-view-tree').getAttribute('title'), /以文件树显示更改/);
    assert.equal(await page.locator('#gv-view-flat').getAttribute('aria-label'), '平铺列表');
    assert.equal(errors.length, 0);
    await browser.close();

    // The view mode and per-folder collapse state are restored from saved webview state.
    const persisted = await openHarness('gitview', {
      ...GITVIEW_SIZE,
      state: {
        viewMode: 'tree',
        drafts: {
          '/Users/idea/IdeaProjects/demo': {
            message: '',
            amend: false,
            unchecked: [],
            selectedPath: null,
            collapsedChanges: false,
            collapsedUnversioned: false,
            collapsedDirs: ['changes:src'],
          },
        },
      },
    });
    await initGitView(persisted.page, gitViewFixture());
    assert.equal(await persisted.page.locator('#gv-view-tree').getAttribute('aria-pressed'), 'true');
    assert.equal(
      await persisted.page
        .locator('.folder-row[data-dir="src"][data-group="changes"] .gv-folder-chevron')
        .getAttribute('aria-expanded'),
      'false',
    );
    assert.equal(
      await persisted.page.locator('.file-row[data-path="src/app.ts"]').count(),
      0,
    );
    assert.equal(
      await persisted.page.locator('.file-row[data-path="legacy/old-config.ts"]').count(),
      1,
    );
    assert.equal(persisted.errors.length, 0);
    await persisted.browser.close();
  });

  await test('gitview: flat list prioritizes file names and tree keeps scroll on click', async () => {
    const longPath =
      'src/very/deeply/nested/directory/structure/that/is/quite/long/for/testing/format.ts';
    const flatState = gitViewFixture();
    flatState.active.files.push(gitViewFile(longPath, 'modified'));
    const flat = await openHarness('gitview', GITVIEW_SIZE);
    await initGitView(flat.page, flatState);
    const flatRow = flat.page.locator(`.file-row[data-path="${longPath}"]`);
    assert.equal(await flatRow.getAttribute('title'), longPath);
    assert.equal(await flatRow.locator('.gv-file-dir').getAttribute('title'), longPath);
    const nameMetrics = await flatRow.locator('.gv-file-name').evaluate((el) => ({
      text: el.textContent,
      clientWidth: el.clientWidth,
      scrollWidth: el.scrollWidth,
    }));
    assert.equal(nameMetrics.text, 'format.ts');
    assert.ok(
      nameMetrics.scrollWidth <= nameMetrics.clientWidth + 1,
      `file name should not be truncated before the directory (${JSON.stringify(nameMetrics)})`,
    );
    const dirMetrics = await flatRow.locator('.gv-file-dir').evaluate((el) => ({
      clientWidth: el.clientWidth,
      scrollWidth: el.scrollWidth,
    }));
    assert.ok(
      dirMetrics.scrollWidth > dirMetrics.clientWidth,
      'long directory path should be truncated',
    );
    assert.equal(flat.errors.length, 0);
    await flat.browser.close();

    const treeState = gitViewFixture();
    treeState.active.files = [];
    for (let i = 0; i < 30; i += 1) {
      treeState.active.files.push(
        gitViewFile(
          `folder-${String(i).padStart(2, '0')}/file-${String(i).padStart(2, '0')}.txt`,
          'modified',
        ),
      );
    }
    const tree = await openHarness('gitview', { width: 380, height: 520 });
    await initGitView(tree.page, treeState);
    await tree.page.locator('#gv-view-tree').click();
    const scrollBefore = await tree.page.locator('#gv-tree').evaluate((el) => {
      el.scrollTop = 120;
      return el.scrollTop;
    });
    assert.ok(scrollBefore > 0, 'tree should be scrollable');
    await tree.page.locator('.folder-row').nth(4).evaluate((el) => el.click());
    assert.equal(await tree.page.locator('.file-row').count(), 29);
    assert.equal(
      await tree.page.locator('#gv-tree').evaluate((el) => el.scrollTop),
      scrollBefore,
      'collapsing a folder in tree mode should keep the scroll position',
    );
    const fileRow = tree.page.locator('.file-row').nth(12);
    const filePath = await fileRow.getAttribute('data-path');
    await fileRow.evaluate((el) => el.click());
    assert.equal(
      await tree.page.locator('.file-row.selected').getAttribute('data-path'),
      filePath,
    );
    assert.equal(
      await tree.page.locator('#gv-tree').evaluate((el) => el.scrollTop),
      scrollBefore,
      'selecting a file in tree mode should keep the scroll position',
    );
    assert.equal(tree.errors.length, 0);
    await tree.browser.close();
  });

  await test('gitview: conflicts and operation banners', async () => {
    const { browser, page } = await openHarness('gitview', GITVIEW_SIZE);
    await initGitView(page, gitViewConflictFixture());
    assert.match(await page.locator('.gv-conflict-banner').innerText(), /2 unresolved conflicts/);
    assert.match(
      await page.locator('.gv-op-banner').innerText(),
      /Merging branch jb\/updates into branch feature\/merge-work/,
    );
    assert.equal(await page.locator('#gv-continue').count(), 0);
    assert.equal(await page.locator('#gv-abort').count(), 1);
    await page.locator('#gv-message').fill('resolve');
    assert.equal(await page.locator('#gv-commit').isDisabled(), true);
    assert.equal(await page.locator('#gv-commit-push').isDisabled(), true);
    assert.match(await page.locator('#gv-commit').getAttribute('title'), /Resolve conflicts before committing/);
    assert.equal(await page.locator('.gv-row[data-path="src/app.ts"] .gv-check').isDisabled(), true);
    assert.equal(await page.locator('.gv-row[data-path="src/app.ts"] .gv-check').isChecked(), true);
    assert.match(await page.locator('#gv-merge-conflicts-row').innerText(), /Merge Conflicts\s+Resolve/);
    const rows = await page.locator('.gv-row').evaluateAll((els) => els.map((el) => el.dataset.path));
    assert.deepEqual(rows, ['src/core/parser.ts', 'docs/guide.md', 'src/app.ts', 'notes/todo.md']);
    await clearPosted(page);
    await page.locator('.gv-row[data-path="src/core/parser.ts"]').click();
    assert.deepEqual(await posted(page), [
      { type: 'resolveFile', repoRoot: '/Users/idea/IdeaProjects/demo', path: 'src/core/parser.ts' },
    ]);
    await page.locator('.gv-row[data-path="docs/guide.md"]').click({ button: 'right' });
    assert.deepEqual(await page.locator('.popover .menu-item .menu-label').allInnerTexts(), [
      'Resolve Manually...',
      'Resolve Conflicts...',
    ]);
    await page.locator('.popover .menu-item').nth(1).click();
    assert.deepEqual(await posted(page).then((m) => m.slice(-1)), [
      { type: 'resolveConflicts', repoRoot: '/Users/idea/IdeaProjects/demo' },
    ]);
    await page.locator('#gv-resolve-conflicts').click();
    await page.locator('#gv-resolve-link').click();
    const all = await posted(page);
    assert.equal(all.filter((m) => m.type === 'resolveConflicts').length, 3);
    await page.locator('#gv-abort').click();
    assert.deepEqual(await posted(page).then((m) => m.slice(-1)), [
      { type: 'abortOperation', repoRoot: '/Users/idea/IdeaProjects/demo' },
    ]);

    await initGitView(page, gitViewOperationFixture());
    assert.match(
      await page.locator('.gv-op-banner').innerText(),
      /Rebasing branch feature\/rebase-work onto origin\/main/,
    );
    assert.equal(await page.locator('.gv-conflict-banner').count(), 0);
    assert.equal(await page.locator('#gv-continue').isDisabled(), false);
    await page.locator('#gv-message').fill('done');
    assert.equal(await page.locator('#gv-commit').isDisabled(), false);
    assert.equal(await page.locator('.gv-row .gv-check').isDisabled(), true);
    assert.equal(await page.locator('.gv-row .gv-check').isChecked(), true);
    await clearPosted(page);
    await page.locator('#gv-continue').click();
    assert.deepEqual(await posted(page), [
      { type: 'continueOperation', repoRoot: '/Users/idea/IdeaProjects/demo', requestId: 1 },
    ]);
    assert.equal(await page.locator('.gv-busy-text').innerText(), 'Continuing...');
    assert.equal(await page.locator('#gv-continue').isDisabled(), true);
    assert.equal(await page.locator('#gv-abort').isDisabled(), true);
    await send(page, { type: 'operationResult', requestId: 1, ok: true, state: gitViewFixture() });
    assert.equal(await page.locator('.gv-op-banner').count(), 0);
    await browser.close();
  });

  await test('gitview: settings menu, repository switcher, empty states and locale', async () => {
    const { browser, page, errors } = await openHarness('gitview', GITVIEW_SIZE);
    await initGitView(page, gitViewFixture());
    await page.locator('#gv-settings').click();
    const labels = await page.locator('.popover .menu-item').evaluateAll((els) =>
      els.map((el) => ({
        text: el.querySelector('.menu-label')?.textContent,
        disabled: el.disabled,
        checked: el.querySelector('.icon') !== null,
      })),
    );
    assert.deepEqual(
      labels.map((l) => l.text),
      [
        'Pull strategy',
        'Merge',
        'Rebase',
        'Fast-forward only',
        'Branches...',
        'Manage Remotes...',
        'Refresh',
      ],
    );
    assert.equal(labels[0].disabled, true);
    assert.equal(labels[1].checked, true);
    assert.equal(labels[0].checked, false);
    await clearPosted(page);
    await page.locator('.popover .menu-item', { hasText: 'Rebase' }).click();
    assert.deepEqual(await posted(page), [{ type: 'setPullStrategy', strategy: 'rebase' }]);
    assert.equal(await page.locator('.popover').count(), 0);
    assert.match(await page.locator('#gv-pull').getAttribute('title'), /Pull changes \(Rebase\)/);
    await page.locator('#gv-settings').click();
    await page.locator('.popover .menu-item', { hasText: 'Manage Remotes...' }).click();
    assert.deepEqual(await posted(page).then((m) => m.slice(-1)), [{ type: 'manageRemotes' }]);

    await page.locator('#gv-repo-btn').click();
    const repoItems = await page.locator('.popover .menu-item').allInnerTexts();
    assert.deepEqual(repoItems, ['demo', 'intellij-platform']);
    await clearPosted(page);
    await page.locator('.popover .menu-item').nth(1).click();
    assert.deepEqual(await posted(page), [
      { type: 'selectRepo', root: '/Users/idea/IdeaProjects/intellij-platform' },
    ]);

    const single = gitViewFixture();
    single.repos = [single.repos[0]];
    await send(page, { type: 'update', state: single });
    assert.equal(await page.locator('#gv-repo-btn').count(), 0);
    assert.equal(await page.locator('.gv-header .gv-repo-name').innerText(), 'demo');

    await initGitView(page, gitViewCleanFixture());
    assert.equal(await page.locator('.gv-tree .gv-empty-title').innerText(), 'No local changes');
    assert.equal(await page.locator('.gv-group-row').count(), 0);
    assert.equal(await page.locator('#gv-commit').isDisabled(), true);

    await initGitView(page, gitViewNoRemoteFixture());
    assert.equal(await page.locator('.gv-upstream').innerText(), 'No upstream');
    assert.equal(await page.locator('.gv-track-chip').count(), 0);
    assert.equal(await page.locator('#gv-fetch').isDisabled(), true);
    assert.equal(await page.locator('#gv-pull').isDisabled(), true);
    assert.equal(await page.locator('#gv-push').isDisabled(), true);
    assert.equal(await page.locator('#gv-remotes').isDisabled(), false);
    await page.locator('#gv-message').fill('local commit');
    assert.equal(await page.locator('#gv-commit').isDisabled(), false);
    assert.equal(await page.locator('#gv-commit-push').isDisabled(), true);
    assert.match(await page.locator('#gv-commit-push').getAttribute('title'), /No remotes configured/);

    const detached = gitViewFixture();
    detached.active.detached = true;
    detached.active.branch = '';
    detached.active.ahead = 0;
    detached.active.behind = 0;
    detached.active.hasHead = true;
    await send(page, { type: 'update', state: detached });
    assert.equal(await page.locator('.gv-branch-name').innerText(), 'detached HEAD');
    assert.equal(await page.locator('#gv-pull').isDisabled(), true);
    assert.equal(await page.locator('#gv-push').isDisabled(), true);

    const unborn = gitViewFixture();
    unborn.active.hasHead = false;
    delete unborn.active.lastCommit;
    delete unborn.active.upstream;
    unborn.active.ahead = 0;
    unborn.active.behind = 0;
    await send(page, { type: 'update', state: unborn });
    assert.equal(await page.locator('#gv-amend').isDisabled(), true);
    await page.locator('#gv-message').fill('initial');
    assert.equal(await page.locator('#gv-commit').isDisabled(), false);

    await initGitView(page, gitViewNoRepoFixture());
    assert.match(await page.locator('.gv-empty-full').innerText(), /No Git repository/);
    assert.equal(await page.locator('#gv-message').count(), 0);

    await initGitView(page, gitViewFixture(), 'zh');
    assert.deepEqual(await page.locator('.gv-quick-label').allInnerTexts(), ['获取', '拉取', '推送', '远程']);
    const zhGroups = await page.locator('.gv-group-row').allInnerTexts();
    assert.match(zhGroups[0], /更改\s+5 个文件/);
    assert.match(zhGroups[1], /未跟踪的文件\s+2 个文件/);
    assert.equal(await page.locator('#gv-message').getAttribute('placeholder'), '提交消息');
    assert.equal(await page.locator('#gv-commit').innerText(), '提交');
    assert.equal(await page.locator('#gv-commit-push').innerText(), '提交并推送...');
    assert.match(await page.locator('.gv-amend-label').innerText(), /修改上次提交/);
    assert.match(await page.locator('#gv-pull').getAttribute('title'), /拉取更改（合并）/);
    await send(page, { type: 'locale', locale: 'en' });
    assert.equal(await page.locator('#gv-commit').innerText(), 'Commit');
    await send(page, { type: 'locale', locale: 'zh' });
    assert.equal(await page.locator('#gv-commit').innerText(), '提交');
    await send(page, { type: 'notice', notice: { level: 'info', message: '你好' } });
    assert.match(await page.locator('.toast-info').innerText(), /你好/);
    assert.equal(errors.length, 0);
    await browser.close();
  });
}

import assert from 'node:assert/strict';
import {
  branchesFixture,
  branchesDetachedFixture,
  branchesNoRepoFixture,
  gitViewFixture,
} from './fixtures.mjs';

function withCurrentBranch(name) {
  const state = branchesFixture();
  state.active.currentBranch = name;
  state.active.detached = false;
  if (!state.active.local.some((branch) => branch.name === name)) {
    state.active.local.push({
      name,
      current: false,
      upstream: `origin/${name}`,
      ahead: 0,
      behind: 0,
      gone: false,
      shortHash: '5555555',
      subject: 'remote feature',
      date: '2026-12-16T09:00:00+08:00',
    });
  }
  for (const branch of state.active.local) {
    branch.current = branch.name === name;
  }
  state.active.local.sort((a, b) => {
    if (a.current !== b.current) return a.current ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  state.active.remote = state.active.remote.map((branch) => ({
    ...branch,
    currentUpstream: branch.branch === name,
  }));
  return state;
}

export async function runBranchesTests({ test, openHarness, send, posted, clearPosted }) {
  const SIZE = { width: 380, height: 760 };
  const REPO = '/Users/idea/IdeaProjects/demo';
  const initBranches = (page, state, locale = 'en') =>
    send(page, { type: 'init', locale, state });

  await test('branches: lists local and remote branches, filters and checks out', async () => {
    const { browser, page, errors } = await openHarness('branches', SIZE);
    await initBranches(page, branchesFixture());
    assert.equal(await page.locator('.branches-repo-name').innerText(), 'demo');
    assert.equal(await page.locator('#branches-repo-btn').count(), 1);
    // Current branch is shown by the highlighted row, not a header pill.
    assert.equal(await page.locator('.branches-current-pill').count(), 0);
    assert.deepEqual(
      await page.locator('.branches-panel-title').allInnerTexts(),
      ['Local Branches', 'Remote Branches'],
    );
    assert.equal(await page.locator('.branch-row.local').count(), 4);
    assert.equal(await page.locator('.branch-row.remote').count(), 4);
    // Search stays hidden until the view title bar icon opens it.
    assert.equal(await page.locator('.branches-filter-bar').count(), 0);
    assert.equal(await page.locator('#branches-filter').count(), 0);
    assert.equal(await page.locator('#branches-refresh').count(), 0);

    // Sections collapse individually.
    await page.locator('#branches-local-toggle').click();
    assert.equal(await page.locator('.branches-panel.local').getAttribute('class'), 'branches-panel local collapsed');
    assert.equal(await page.locator('.branch-row.local').count(), 0);
    assert.equal(await page.locator('#branches-local-toggle').getAttribute('aria-expanded'), 'false');
    await page.locator('#branches-local-toggle').click();
    assert.equal(await page.locator('.branch-row.local').count(), 4);
    const currentRow = page.locator('.branch-row.local[data-current="true"]');
    assert.equal(await currentRow.getAttribute('data-name'), 'feature/git-sidebar');
    assert.equal(await currentRow.locator('.branch-badge.current').innerText(), 'current');
    assert.equal(await currentRow.locator('.branch-checkout-btn').count(), 0);
    // Rows use compact single-line file-list layout.
    const mainRow = page.locator('.branch-row.local[data-name="main"]');
    const mainBox = await mainRow.boundingBox();
    assert.ok(mainBox && mainBox.height <= 27, `expected compact row height, got ${mainBox?.height}`);
    const headBox = await page.locator('#branches-local-toggle').boundingBox();
    assert.ok(headBox && headBox.height <= 29, `expected compact section header, got ${headBox?.height}`);
    assert.equal(await mainRow.locator('.branch-upstream').innerText(), 'origin/main');
    assert.equal(await mainRow.locator('.branch-upstream').getAttribute('title'), 'tracking origin/main');
    const behind = mainRow.locator('.branch-track-item.behind');
    assert.equal(await behind.innerText(), '↓1');
    assert.equal(await behind.getAttribute('title'), '1 behind');
    assert.equal(await currentRow.locator('.branch-track-item.ahead').innerText(), '↑2');
    const goneRow = page.locator('.branch-row.local[data-name="gone-branch"]');
    assert.equal(await goneRow.locator('.branch-upstream').innerText(), 'origin/gone-branch');
    assert.equal(await goneRow.locator('.branch-track-item.gone').innerText(), 'upstream gone');
    const plainRow = page.locator('.branch-row.local[data-name="legacy/old-branch"]');
    assert.equal(await plainRow.locator('.branch-subject').innerText(), 'old work');
    assert.equal(await plainRow.locator('.branch-upstream').count(), 0);
    const upstreamRemote = page.locator('.branch-row.remote[data-name="origin/feature/git-sidebar"]');
    assert.equal(await upstreamRemote.locator('.branch-badge.upstream').innerText(), 'upstream');
    const remoteOnly = page.locator('.branch-row.remote[data-name="origin/remote-only"]');
    const remoteOnlyCheckout = remoteOnly.locator('.branch-checkout-btn');
    assert.equal(await remoteOnlyCheckout.innerText(), '');
    assert.equal(await remoteOnlyCheckout.locator('.icon').count(), 1);
    assert.equal(await remoteOnlyCheckout.getAttribute('aria-label'), 'Checkout origin/remote-only');
    assert.equal(
      await remoteOnlyCheckout.getAttribute('title'),
      'Check out this branch',
    );
    const remoteMain = page.locator('.branch-row.remote[data-name="origin/main"]');
    assert.match(
      await remoteMain.locator('.branch-checkout-btn').getAttribute('title'),
      /local branch with this name exists/,
    );
    const mainCheckoutBox = await mainRow.locator('.branch-checkout-btn').boundingBox();
    assert.ok(
      mainCheckoutBox && mainCheckoutBox.width <= 21 && mainCheckoutBox.height <= 21,
      `expected compact icon checkout button, got ${JSON.stringify(mainCheckoutBox)}`,
    );

    // Search icon in the view title bar sends focusFilter to reveal the filter.
    await send(page, { type: 'focusFilter' });
    assert.equal(await page.locator('.branches-filter-bar').count(), 1);
    assert.equal(await page.locator('#branches-filter').count(), 1);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'branches-filter');
    assert.equal(await page.locator('#branches-filter').getAttribute('placeholder'), 'Filter branches');

    // Filtering both columns.
    await page.locator('#branches-filter').fill('remote-only');
    assert.equal(await page.locator('.branch-row.local').count(), 0);
    assert.match(await page.locator('.branches-list[data-kind="local"]').innerText(), /No matching branches/);
    assert.equal(await page.locator('.branch-row.remote').count(), 1);
    assert.equal(await page.locator('.branches-panel.local .branches-panel-count').innerText(), '0/4');
    await page.locator('#branches-filter').fill('');
    assert.equal(await page.locator('.branch-row.local').count(), 4);
    // Escape clears a non-empty filter first, then closes the search bar.
    await page.locator('#branches-filter').fill('legacy');
    assert.equal(await page.locator('.branch-row.local').count(), 1);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#branches-filter').count(), 1);
    assert.equal(await page.locator('#branches-filter').inputValue(), '');
    assert.equal(await page.locator('.branch-row.local').count(), 4);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.branches-filter-bar').count(), 0);
    // focusFilter while open keeps text selected; close button clears and hides.
    await send(page, { type: 'focusFilter' });
    await page.locator('#branches-filter').fill('remote');
    await send(page, { type: 'focusFilter' });
    assert.equal(await page.locator('#branches-filter').inputValue(), 'remote');
    assert.equal(
      await page.evaluate(() => {
        const input = document.getElementById('branches-filter');
        return input && input.selectionStart === 0 && input.selectionEnd === input.value.length;
      }),
      true,
    );
    await page.locator('#branches-filter-close').click();
    assert.equal(await page.locator('.branches-filter-bar').count(), 0);
    assert.equal(await page.locator('.branch-row.remote').count(), 4);

    // Direct local checkout posts request and shows pending state.
    await clearPosted(page);
    await mainRow.locator('.branch-checkout-btn').click();
    assert.deepEqual(await posted(page), [
      {
        type: 'checkout',
        requestId: 1,
        repoRoot: REPO,
        target: { kind: 'local', name: 'main' },
        strategy: 'direct',
      },
    ]);
    const busyCheckout = mainRow.locator('.branch-checkout-btn');
    assert.equal(await busyCheckout.innerText(), '');
    assert.equal(await busyCheckout.locator('.branches-spinner').count(), 1);
    assert.equal(await busyCheckout.getAttribute('aria-label'), 'Switching...');
    assert.equal(await busyCheckout.isDisabled(), true);
    assert.equal(await page.locator('.branch-checkout-btn:not([disabled])').count(), 0);
    await send(page, {
      type: 'checkoutResult',
      requestId: 1,
      status: 'ok',
      repoRoot: REPO,
      target: { kind: 'local', name: 'main' },
      state: withCurrentBranch('main'),
      successMessage: "Switched to branch 'main'.",
    });
    assert.equal(
      await page.locator('.branch-row.local[data-current="true"]').getAttribute('data-name'),
      'main',
    );
    assert.match(await page.locator('.toast-success').innerText(), /Switched to branch 'main'/);
    assert.equal(await page.locator('.branches-modal-backdrop').count(), 0);

    // Remote checkout request (double click row).
    await clearPosted(page);
    await remoteOnly.dblclick();
    assert.deepEqual(await posted(page), [
      {
        type: 'checkout',
        requestId: 2,
        repoRoot: REPO,
        target: { kind: 'remote', remote: 'origin', branch: 'remote-only' },
        strategy: 'direct',
      },
    ]);
    await send(page, {
      type: 'checkoutResult',
      requestId: 2,
      status: 'ok',
      repoRoot: REPO,
      target: { kind: 'remote', remote: 'origin', branch: 'remote-only' },
      state: withCurrentBranch('remote-only'),
      successMessage: "Switched to a new branch 'remote-only' tracking 'origin/remote-only'.",
    });
    assert.match(await page.locator('.toast-success').last().innerText(), /remote-only/);
    assert.equal(await page.locator('.branch-row.local[data-current="true"]').count(), 1);
    assert.equal(await page.locator('.branches-spinner').count(), 0);
    assert.equal(errors.length, 0);
    await browser.close();
  });

  await test('branches: conflict prompt supports stash, force, retry, cancel and blocked', async () => {
    const { browser, page, errors } = await openHarness('branches', SIZE);
    await initBranches(page, branchesFixture());
    const target = { kind: 'local', name: 'main' };
    const mainRow = page.locator('.branch-row.local[data-name="main"]');
    await clearPosted(page);
    await mainRow.locator('.branch-checkout-btn').click();
    const direct = await posted(page);
    assert.equal(direct[0].requestId, 1);
    await send(page, {
      type: 'checkoutResult',
      requestId: 1,
      status: 'conflict',
      repoRoot: REPO,
      target,
      state: branchesFixture(),
      conflicts: ['src/app.ts', 'shared.txt'],
    });
    assert.equal(
      await page.locator('.branches-modal-title').innerText(),
      'Local changes would be overwritten',
    );
    assert.match(await page.locator('.branches-modal-message').innerText(), /Switching to main/);
    assert.deepEqual(await page.locator('.branches-conflict-path').allInnerTexts(), [
      'src/app.ts',
      'shared.txt',
    ]);
    assert.equal(await page.locator('#branches-conflict-smart').innerText(), 'Stash and Switch');
    assert.equal(await page.locator('#branches-conflict-force').innerText(), 'Discard and Switch');
    assert.equal(await page.locator('#branches-conflict-cancel').innerText(), 'Cancel');

    // Smart checkout request fails and keeps the dialog open with the error.
    await clearPosted(page);
    await page.locator('#branches-conflict-smart').click();
    let msgs = await posted(page);
    assert.deepEqual(msgs, [
      {
        type: 'checkout',
        requestId: 2,
        repoRoot: REPO,
        target,
        strategy: 'smart',
      },
    ]);
    assert.equal(await page.locator('.branches-modal-busy').count(), 1);
    assert.equal(await page.locator('#branches-conflict-smart').isDisabled(), true);
    assert.equal(await page.locator('#branches-conflict-force').isDisabled(), true);
    await send(page, {
      type: 'checkoutResult',
      requestId: 2,
      status: 'error',
      repoRoot: REPO,
      target,
      state: branchesFixture(),
      error: 'stash failed',
    });
    assert.equal(await page.locator('.branches-modal-error').innerText(), 'stash failed');
    assert.equal(await page.locator('#branches-conflict-smart').isDisabled(), false);

    // Force checkout succeeds and closes the modal.
    await clearPosted(page);
    await page.locator('#branches-conflict-force').click();
    msgs = await posted(page);
    assert.equal(msgs[0].strategy, 'force');
    assert.equal(msgs[0].requestId, 3);
    await send(page, {
      type: 'checkoutResult',
      requestId: 3,
      status: 'ok',
      repoRoot: REPO,
      target,
      state: withCurrentBranch('main'),
      successMessage: "Switched to branch 'main'.",
    });
    assert.equal(await page.locator('.branches-modal-backdrop').count(), 0);
    assert.equal(
      await page.locator('.branch-row.local[data-current="true"]').getAttribute('data-name'),
      'main',
    );

    // Conflict prompt canceled with Escape (no request posted).
    await clearPosted(page);
    await page.locator('.branch-row.local[data-name="legacy/old-branch"] .branch-checkout-btn').click();
    const cancelReq = await posted(page);
    await send(page, {
      type: 'checkoutResult',
      requestId: cancelReq[0].requestId,
      status: 'conflict',
      repoRoot: REPO,
      target: { kind: 'local', name: 'legacy/old-branch' },
      state: withCurrentBranch('main'),
      conflicts: [],
    });
    assert.equal(await page.locator('.branches-modal-backdrop').count(), 1);
    await clearPosted(page);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.branches-modal-backdrop').count(), 0);
    assert.deepEqual(await posted(page), []);

    // Smart checkout can succeed with a stash conflict warning.
    await page.locator('.branch-row.local[data-name="legacy/old-branch"] .branch-checkout-btn').click();
    const smartReq = await posted(page);
    await send(page, {
      type: 'checkoutResult',
      requestId: smartReq[0].requestId,
      status: 'conflict',
      repoRoot: REPO,
      target: { kind: 'local', name: 'legacy/old-branch' },
      state: withCurrentBranch('main'),
      conflicts: ['shared.txt'],
    });
    await clearPosted(page);
    await page.locator('#branches-conflict-smart').click();
    const smartReq2 = await posted(page);
    await send(page, {
      type: 'checkoutResult',
      requestId: smartReq2[0].requestId,
      status: 'ok',
      repoRoot: REPO,
      target: { kind: 'local', name: 'legacy/old-branch' },
      state: withCurrentBranch('legacy/old-branch'),
      successMessage: "Switched to branch 'legacy/old-branch'.",
      warning: 'Switched to legacy/old-branch, but restoring stashed changes produced conflicts.',
    });
    assert.equal(await page.locator('.branches-modal-backdrop').count(), 0);
    assert.match(await page.locator('.toast-warning').innerText(), /produced conflicts/);

    // Blocked checkout prompts to open the conflicts dialog.
    await clearPosted(page);
    await page.locator('.branch-row.local[data-name="main"] .branch-checkout-btn').click();
    const blockedReq = await posted(page);
    await send(page, {
      type: 'checkoutResult',
      requestId: blockedReq[0].requestId,
      status: 'blocked',
      repoRoot: REPO,
      target,
      state: withCurrentBranch('legacy/old-branch'),
      operation: 'merge',
    });
    assert.equal(await page.locator('.branches-modal-title').innerText(), 'Cannot switch branches');
    assert.match(await page.locator('.branches-modal-message').innerText(), /merge/);
    await clearPosted(page);
    await page.locator('#branches-open-conflicts').click();
    assert.deepEqual(await posted(page), [{ type: 'resolveConflicts', repoRoot: REPO }]);
    assert.equal(await page.locator('.branches-modal-backdrop').count(), 0);
    assert.equal(errors.length, 0);
    await browser.close();
  });

  await test('branches: repository switch, locale, detached HEAD and empty states', async () => {
    const { browser, page, errors } = await openHarness('branches', SIZE);
    await initBranches(page, branchesFixture());
    await page.locator('#branches-repo-btn').click();
    assert.deepEqual(await page.locator('.popover .menu-item').allInnerTexts(), [
      'demo',
      'intellij-platform',
    ]);
    await clearPosted(page);
    await page.locator('.popover .menu-item').nth(1).click();
    assert.deepEqual(await posted(page), [
      { type: 'selectRepo', root: '/Users/idea/IdeaProjects/intellij-platform' },
    ]);
    await send(page, { type: 'locale', locale: 'zh' });
    assert.deepEqual(
      await page.locator('.branches-panel-title').allInnerTexts(),
      ['本地分支', '远程分支'],
    );
    const zhCheckout = page.locator('.branch-checkout-btn').first();
    assert.equal(await zhCheckout.innerText(), '');
    assert.equal(await zhCheckout.locator('.icon').count(), 1);
    assert.match(await zhCheckout.getAttribute('aria-label'), /^检出 /);
    assert.equal(await zhCheckout.getAttribute('title'), '检出并切换到此分支');
    await send(page, { type: 'focusFilter' });
    assert.equal(await page.locator('#branches-filter').getAttribute('placeholder'), '筛选分支');
    assert.equal(await page.locator('#branches-filter-close').getAttribute('aria-label'), '清空筛选并关闭搜索');
    await page.locator('#branches-filter-close').click();
    assert.equal(await page.locator('.branches-filter-bar').count(), 0);
    assert.equal(await page.locator('.branch-badge.current').innerText(), '当前');
    assert.equal(await page.locator('.branch-badge.upstream').innerText(), '上游');
    assert.equal(await page.locator('.branches-footer').count(), 0);
    assert.equal(await page.locator('.branches-hint').count(), 0);
    await send(page, { type: 'locale', locale: 'en' });

    // Single-repository workspaces hide the header row entirely.
    const singleRepo = branchesFixture();
    singleRepo.repos = singleRepo.repos.slice(0, 1);
    await initBranches(page, singleRepo);
    assert.equal(await page.locator('.branches-top').count(), 0);
    assert.equal(await page.locator('.branches-repo-name').count(), 0);
    assert.equal(await page.locator('.branches-current-pill').count(), 0);
    assert.equal(
      await page.locator('.branch-row.local[data-current="true"]').getAttribute('data-name'),
      'feature/git-sidebar',
    );

    await initBranches(page, branchesDetachedFixture());
    assert.equal(await page.locator('.branches-top').count(), 1);
    assert.match(await page.locator('.branches-current-name').innerText(), /detached HEAD · abcdef1/);
    assert.equal(await page.locator('.branch-row.local.current').count(), 0);
    assert.equal(await page.locator('.branch-row.local .branch-checkout-btn').count(), 4);

    await initBranches(page, branchesNoRepoFixture());
    assert.match(await page.locator('.branches-empty-full').innerText(), /No Git repository/);
    assert.equal(await page.locator('#branches-close').count(), 0);
    assert.equal(await page.locator('.branches-footer').count(), 0);
    assert.equal(await page.locator('.branches-hint').count(), 0);
    assert.equal(errors.length, 0);
    await browser.close();
  });

  await test('gitview: branch pill opens the branches drawer and settings menu lists Branches', async () => {
    const { browser, page, errors } = await openHarness('gitview', { width: 380, height: 860 });
    await send(page, { type: 'init', locale: 'en', state: gitViewFixture() });
    await clearPosted(page);
    await page.locator('#gv-branch-btn').click();
    assert.deepEqual(await posted(page), [
      { type: 'manageBranches', repoRoot: '/Users/idea/IdeaProjects/demo' },
    ]);
    await page.locator('#gv-settings').click();
    assert.deepEqual(
      await page.locator('.popover .menu-item .menu-label').allInnerTexts(),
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
    await clearPosted(page);
    await page.locator('.popover .menu-item', { hasText: 'Branches...' }).click();
    assert.deepEqual(await posted(page), [
      { type: 'manageBranches', repoRoot: '/Users/idea/IdeaProjects/demo' },
    ]);
    assert.equal(errors.length, 0);
    await browser.close();
  });
}

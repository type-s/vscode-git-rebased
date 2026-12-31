import assert from 'node:assert/strict';
import {
  historyFixture,
  historyMergeFilesFixture,
  historyChangedFilesFixture,
  historyEmptyFixture,
  historyNoRepoFixture,
  historyReviewFixture,
} from './fixtures.mjs';

export async function runHistoryTests({ test, openHarness, send, posted, clearPosted }) {
  const HISTORY_SIZE = { width: 380, height: 860 };
  const REPO = '/Users/idea/IdeaProjects/demo';
  const MERGE_HASH = '1'.repeat(40);
  const initHistory = (page, state, locale = 'en') =>
    send(page, { type: 'init', locale, state });

  await test('history: renders commit list, expands merge files and opens review', async () => {
    const { browser, page, errors } = await openHarness('history', HISTORY_SIZE);
    await initHistory(page, historyFixture());
    assert.equal(await page.locator('.hist-repo-name').innerText(), 'demo');
    assert.equal(await page.locator('#hist-repo-btn').count(), 1);
    // Current branch and commit count are not shown in a header row/pill.
    assert.equal(await page.locator('.hist-branch-pill').count(), 0);
    assert.equal(await page.locator('.hist-count').count(), 0);
    assert.equal(await page.locator('.hist-sub-row').count(), 0);
    assert.equal(await page.locator('.hist-row').count(), 4);
    assert.equal(await page.locator('.hist-row[data-merge="true"]').count(), 1);
    assert.equal(
      await page.locator('.hist-row[data-merge="true"]').getAttribute('aria-expanded'),
      'false',
    );
    const mergeRow = page.locator('.hist-row[data-merge="true"]');
    assert.equal(await mergeRow.locator('.hist-node.merge').count(), 1);
    // Collapsed rows show subject and author; details live in manual expansion.
    assert.equal(await page.locator('.hist-row .hist-meta').count(), 0);
    assert.equal(await page.locator('.hist-row .hist-badge').count(), 0);
    assert.equal(await page.locator('.hist-row .hist-ref').count(), 0);
    assert.equal(await page.locator('.hist-row .hist-hash').count(), 0);
    assert.equal(await mergeRow.getAttribute('title'), null);
    const mergeBox = await mergeRow.boundingBox();
    assert.ok(mergeBox && mergeBox.height <= 27, `expected compact commit row, got ${mergeBox?.height}`);
    assert.equal(await mergeRow.locator('.hist-row-author').innerText(), 'Allen Yang');
    assert.match(
      await page.locator('.hist-row').first().locator('.hist-subject').innerText(),
      /Merge branch feature\/merge-work/,
    );
    assert.equal(
      await page
        .locator(`.hist-row[data-hash="${'2'.repeat(40)}"] .hist-row-author`)
        .innerText(),
      'Jane Doe',
    );
    // Hovering no longer opens an overlay; commit details are shown by manual expansion.
    await mergeRow.hover();
    await page.waitForTimeout(320);
    assert.equal(await page.locator('.hist-hover-card').count(), 0);
    await page.mouse.move(0, 0);
    assert.equal(await page.locator('.hist-files').count(), 0);

    // Right-clicking the commit message offers a copy action via the host clipboard.
    await page
      .locator('.hist-row')
      .first()
      .locator('.hist-subject')
      .click({ button: 'right' });
    assert.equal(
      await page.locator('.popover.context-menu .menu-item .menu-label').innerText(),
      'Copy Commit Message',
    );
    await clearPosted(page);
    await page.locator('.popover.context-menu .menu-item').click();
    assert.deepEqual(await posted(page), [
      {
        type: 'copyText',
        kind: 'message',
        text: 'Merge branch feature/merge-work into main',
      },
    ]);
    assert.equal(await mergeRow.getAttribute('aria-expanded'), 'false');

    await clearPosted(page);
    await mergeRow.click();
    assert.deepEqual(await posted(page), [
      { type: 'loadCommitFiles', repoRoot: REPO, hash: MERGE_HASH },
    ]);
    assert.equal(await mergeRow.getAttribute('aria-expanded'), 'true');
    assert.match(await page.locator('.hist-files-state').innerText(), /Loading files/);
    assert.equal(await page.locator('.hist-spinner').count(), 1);
    // Expanded details show hash (in place of the former author slot), all authors, date, merge badge and refs.
    assert.equal(await page.locator('.hist-files .hist-details').count(), 1);
    assert.deepEqual(await page.locator('.hist-details .hist-author').allInnerTexts(), [
      'Allen Yang',
      'Claude Code',
    ]);
    const detailsMeta = page.locator('.hist-details .hist-meta');
    assert.match(await detailsMeta.innerText(), /1111111/);
    assert.match(await detailsMeta.innerText(), /2026/);
    assert.equal(await page.locator('.hist-details .hist-hash').innerText(), '1111111');
    assert.equal(await page.locator('.hist-details .hist-badge').innerText(), 'merge');
    assert.deepEqual(await page.locator('.hist-details .hist-ref').allInnerTexts(), [
      'HEAD → main',
      'origin/main',
    ]);

    // Right-clicking the expanded hash copies the full commit hash.
    await page.locator('.hist-details .hist-hash').click({ button: 'right' });
    assert.equal(
      await page.locator('.popover.context-menu .menu-item .menu-label').innerText(),
      'Copy Hash',
    );
    await clearPosted(page);
    await page.locator('.popover.context-menu .menu-item').click();
    assert.deepEqual(await posted(page), [
      { type: 'copyText', kind: 'hash', text: MERGE_HASH },
    ]);
    assert.equal(await page.locator('.popover').count(), 0);
    await send(page, {
      type: 'commitFiles',
      repoRoot: REPO,
      hash: MERGE_HASH,
      files: historyMergeFilesFixture(),
    });
    assert.equal(await page.locator('.hist-files-title').innerText(), 'Handled files');
    assert.deepEqual(
      await page.locator('.hist-file-row').evaluateAll((els) =>
        els.map((el) => [
          el.dataset.path,
          el.dataset.status,
          el.querySelector('.hist-file-name')?.textContent,
          el.querySelector('.hist-file-dir')?.textContent,
        ]),
      ),
      [
        ['src/app.ts', 'modified', 'app.ts', 'src'],
        ['docs/guide.md', 'added', 'guide.md', 'docs'],
      ],
    );
    assert.match(
      await page.locator('.hist-file-row').first().getAttribute('title'),
      /Open three-pane merge review/,
    );
    await clearPosted(page);
    await page.locator('.hist-file-row').first().click();
    assert.deepEqual(await posted(page), [
      {
        type: 'openMergeReview',
        repoRoot: REPO,
        hash: MERGE_HASH,
        path: 'src/app.ts',
      },
    ]);

    // Collapsing and expanding again reuses the loaded file list.
    await clearPosted(page);
    await page.locator('.hist-row[data-merge="true"]').click();
    assert.equal(await page.locator('.hist-files').count(), 0);
    await page.locator('.hist-row[data-merge="true"]').click();
    assert.equal(await page.locator('.hist-file-row').count(), 2);
    assert.deepEqual(await posted(page), []);

    // The title-bar scroll-to-top command message resets the list scroll position.
    await page.evaluate(() => {
      const list = document.getElementById('hist-list');
      list.style.flex = '0 0 100px';
      list.style.height = '100px';
      list.scrollTop = 80;
    });
    assert.ok((await page.evaluate(() => document.getElementById('hist-list').scrollTop)) > 0);
    await send(page, { type: 'scrollToTop' });
    assert.equal(await page.evaluate(() => document.getElementById('hist-list').scrollTop), 0);
    assert.equal(errors.length, 0);
    await browser.close();
  });

  await test('history: file load errors can be retried and commits load more', async () => {
    const { browser, page, errors } = await openHarness('history', HISTORY_SIZE);
    await initHistory(page, historyFixture());
    await clearPosted(page);
    await page.locator('.hist-row[data-merge="true"]').click();
    assert.deepEqual(await posted(page), [
      { type: 'loadCommitFiles', repoRoot: REPO, hash: MERGE_HASH },
    ]);
    await send(page, {
      type: 'commitFiles',
      repoRoot: REPO,
      hash: MERGE_HASH,
      error: 'fatal boom',
    });
    assert.match(
      await page.locator('.hist-files-state.error').innerText(),
      /Could not load files: fatal boom/,
    );
    await clearPosted(page);
    await page.locator('.hist-files-state.error .hist-retry').click();
    assert.deepEqual(await posted(page), [
      { type: 'loadCommitFiles', repoRoot: REPO, hash: MERGE_HASH },
    ]);
    await send(page, {
      type: 'commitFiles',
      repoRoot: REPO,
      hash: MERGE_HASH,
      files: historyMergeFilesFixture(),
    });
    assert.equal(await page.locator('.hist-file-row').count(), 2);

    assert.equal(await page.locator('#hist-load-more').innerText(), 'Load more');
    await clearPosted(page);
    await page.locator('#hist-load-more').click();
    assert.deepEqual(await posted(page), [{ type: 'loadMore' }]);
    assert.equal(await page.locator('#hist-load-more').innerText(), 'Loading...');
    assert.equal(await page.locator('#hist-load-more').isDisabled(), true);
    const more = historyFixture();
    more.active.hasMore = false;
    more.active.commits.push({
      hash: '5'.repeat(40),
      shortHash: '5555555',
      parents: ['4'.repeat(40)],
      author: 'Carol',
      date: '2026-12-14T06:00:00+08:00',
      subject: 'docs: add history guide',
      refs: [],
    });
    await send(page, { type: 'update', state: more });
    assert.equal(await page.locator('.hist-row').count(), 5);
    assert.equal(await page.locator('#hist-load-more').count(), 0);
    assert.equal(await page.locator('.hist-files .hist-file-row').count(), 2);
    assert.equal(errors.length, 0);
    await browser.close();
  });

  await test('history: normal commits expand changed files and open native diff', async () => {
    const { browser, page, errors } = await openHarness('history', HISTORY_SIZE);
    await initHistory(page, historyFixture());
    const normalHash = '2'.repeat(40);
    const normalRow = page.locator(`.hist-row[data-hash="${normalHash}"]`);
    assert.equal(await normalRow.getAttribute('aria-expanded'), 'false');
    assert.equal(await normalRow.getAttribute('role'), 'button');
    assert.equal(await normalRow.locator('.hist-chevron').count(), 1);
    assert.equal(await normalRow.getAttribute('title'), null);
    assert.equal(await normalRow.locator('.hist-row-author').innerText(), 'Jane Doe');
    await normalRow.hover();
    await page.waitForTimeout(320);
    assert.equal(await page.locator('.hist-hover-card').count(), 0);
    await page.mouse.move(0, 0);

    await clearPosted(page);
    await normalRow.click();
    assert.deepEqual(await posted(page), [
      { type: 'loadCommitFiles', repoRoot: REPO, hash: normalHash },
    ]);
    assert.equal(await normalRow.getAttribute('aria-expanded'), 'true');
    assert.match(await page.locator('.hist-files-state').innerText(), /Loading files/);
    assert.equal(await page.locator('.hist-files-title').innerText(), 'Changed files');
    await send(page, {
      type: 'commitFiles',
      repoRoot: REPO,
      hash: normalHash,
      files: historyChangedFilesFixture(),
    });
    assert.equal(await page.locator('.hist-details .hist-hash').innerText(), '2222222');
    assert.deepEqual(await page.locator('.hist-details .hist-author').allInnerTexts(), [
      'Jane Doe',
      'Claude Code',
      'Grace Hopper',
    ]);
    assert.deepEqual(
      await page.locator('.hist-file-row').evaluateAll((els) =>
        els.map((el) => [el.dataset.path, el.dataset.status, el.dataset.oldPath ?? null]),
      ),
      [
        ['src/app.ts', 'modified', null],
        ['docs/new.md', 'renamed', 'docs/old.md'],
        ['legacy/old.ts', 'deleted', null],
      ],
    );
    assert.match(
      await page.locator('.hist-file-row').nth(1).getAttribute('title'),
      /docs\/old\.md → docs\/new\.md/,
    );
    assert.match(
      await page.locator('.hist-file-row').first().getAttribute('title'),
      /Open in VS Code diff/,
    );

    await clearPosted(page);
    await page.locator('.hist-file-row').first().click();
    await page.locator('.hist-file-row').nth(1).click();
    await page.locator('.hist-file-row').nth(2).click();
    assert.deepEqual(await posted(page), [
      {
        type: 'openCommitDiff',
        repoRoot: REPO,
        hash: normalHash,
        path: 'src/app.ts',
        status: 'modified',
      },
      {
        type: 'openCommitDiff',
        repoRoot: REPO,
        hash: normalHash,
        path: 'docs/new.md',
        oldPath: 'docs/old.md',
        status: 'renamed',
      },
      {
        type: 'openCommitDiff',
        repoRoot: REPO,
        hash: normalHash,
        path: 'legacy/old.ts',
        status: 'deleted',
      },
    ]);

    // Collapsing and expanding again reuses the loaded file list.
    await clearPosted(page);
    await normalRow.click();
    assert.equal(await page.locator('.hist-files').count(), 0);
    await normalRow.click();
    assert.equal(await page.locator('.hist-file-row').count(), 3);
    assert.deepEqual(await posted(page), []);

    // Empty commits report no file changes.
    const emptyHash = '3'.repeat(40);
    await clearPosted(page);
    await page.locator(`.hist-row[data-hash="${emptyHash}"]`).click();
    await send(page, { type: 'commitFiles', repoRoot: REPO, hash: emptyHash, files: [] });
    assert.match(await page.locator('.hist-files-state.empty').innerText(), /No file changes in this commit/);
    const emptyDetails = page.locator(`.hist-files[data-hash="${emptyHash}"] .hist-details`);
    assert.deepEqual(await emptyDetails.locator('.hist-author').allInnerTexts(), ['Bob']);
    assert.equal(await emptyDetails.locator('.hist-hash').innerText(), '3333333');
    assert.equal(
      await page.locator(`.hist-row[data-hash="${emptyHash}"] .hist-row-author`).innerText(),
      'Bob',
    );

    await send(page, { type: 'locale', locale: 'zh' });
    assert.equal(await page.locator('.hist-files-title').first().innerText(), '更改的文件');
    await page.locator(`.hist-row[data-hash="${normalHash}"]`).hover();
    await page.waitForTimeout(320);
    assert.equal(await page.locator('.hist-hover-card').count(), 0);
    assert.equal(errors.length, 0);
    await browser.close();
  });

  await test('history: repository menu, locale switch, empty states and detached HEAD', async () => {
    const { browser, page, errors } = await openHarness('history', HISTORY_SIZE);
    await initHistory(page, historyFixture());
    await page.locator('#hist-repo-btn').click();
    assert.deepEqual(await page.locator('.popover .menu-item').allInnerTexts(), [
      'demo',
      'intellij-platform',
    ]);
    await clearPosted(page);
    await page.locator('.popover .menu-item').nth(1).click();
    assert.deepEqual(await posted(page), [
      { type: 'selectRepo', root: '/Users/idea/IdeaProjects/intellij-platform' },
    ]);
    assert.equal(await page.locator('.popover').count(), 0);

    await send(page, { type: 'locale', locale: 'zh' });
    assert.equal(await page.locator('.hist-count').count(), 0);
    await page.locator('.hist-row[data-merge="true"]').click();
    assert.equal(await page.locator('.hist-details .hist-badge').innerText(), '合并');
    assert.equal(await page.locator('.hist-details .hist-hash').innerText(), '1111111');
    await page.locator('.hist-details .hist-hash').click({ button: 'right' });
    assert.equal(
      await page.locator('.popover.context-menu .menu-item .menu-label').innerText(),
      '复制哈希值',
    );
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.popover').count(), 0);
    assert.equal(await page.locator('#hist-load-more').innerText(), '加载更多');
    await page.locator('.hist-row[data-merge="true"]').hover();
    await page.waitForTimeout(320);
    assert.equal(await page.locator('.hist-hover-card').count(), 0);
    await page.mouse.move(0, 0);
    await send(page, { type: 'locale', locale: 'en' });
    assert.equal(await page.locator('.hist-details .hist-badge').innerText(), 'merge');

    const single = historyFixture();
    single.repos = [single.repos[0]];
    await send(page, { type: 'update', state: single });
    assert.equal(await page.locator('#hist-repo-btn').count(), 0);
    assert.equal(await page.locator('.hist-header').count(), 0);
    assert.equal(await page.locator('.hist-header-row').count(), 0);
    assert.equal(await page.locator('.hist-repo-name').count(), 0);

    const detached = historyFixture();
    detached.repos = [detached.repos[0]];
    detached.active.detached = true;
    detached.active.branch = '';
    await send(page, { type: 'update', state: detached });
    assert.equal(await page.locator('.hist-header-row').count(), 1);
    assert.equal(await page.locator('.hist-header .hist-repo-name').innerText(), 'demo');
    assert.equal(await page.locator('.hist-branch-name').innerText(), 'detached HEAD');

    await initHistory(page, historyEmptyFixture());
    assert.match(await page.locator('.hist-empty').innerText(), /No commits yet/);
    assert.equal(await page.locator('.hist-row').count(), 0);
    assert.equal(await page.locator('.hist-header').count(), 0);

    await initHistory(page, historyNoRepoFixture());
    assert.match(await page.locator('.hist-empty-full').innerText(), /No Git repository/);
    assert.equal(await page.locator('.hist-header').count(), 0);
    assert.equal(errors.length, 0);
    await browser.close();
  });

  await test('history: merge review opens read-only three-pane layout', async () => {
    const { browser, page, errors } = await openHarness('merge', {
      width: 1412,
      height: 810,
    });
    await send(page, { type: 'init', state: historyReviewFixture() });
    assert.equal(await page.locator('.merge-app.review-mode').count(), 1);
    assert.match(await page.locator('.window-title').innerText(), /Merge Review for/);
    assert.match(await page.locator('#left-code').innerText(), /main/);
    assert.match(await page.locator('#right-code').innerText(), /feature/);
    assert.deepEqual(
      await page.locator('#center-code .result-cell:not(.gap-cell)').allInnerTexts(),
      ['const value = "resolved";', 'export function run() {', '  return value;', '}'],
    );
    assert.match(
      await page.locator('#center-code .result-cell').first().getAttribute('class'),
      /hl-resolved/,
    );
    assert.match(
      await page.locator('#left-code .cell').first().getAttribute('class'),
      /hl-modified/,
    );
    assert.match(
      await page.locator('#right-code .cell').first().getAttribute('class'),
      /hl-modified/,
    );
    assert.equal(await page.locator('#center-code').getAttribute('contenteditable'), 'false');
    assert.equal(await page.locator('.g-btn').count(), 0);
    assert.equal(await page.locator('#apply-left').count(), 0);
    assert.equal(await page.locator('#apply-all').count(), 0);
    assert.equal(await page.locator('#apply-right').count(), 0);
    assert.equal(await page.locator('#magic-btn').count(), 0);
    assert.match(await page.locator('.toolbar-label').innerText(), /Merge review/);
    assert.equal(await page.locator('.merge-summary').innerText(), 'Read-only merge result');
    assert.match(
      await page.locator('.header-left .changes-from').innerText(),
      /First parent\s+2222222/,
    );
    assert.match(await page.locator('.header-center').innerText(), /Merge result/);
    assert.match(
      await page.locator('.header-right .changes-from').innerText(),
      /Second parent\s+3333333/,
    );
    assert.equal(await page.locator('#accept-left').count(), 0);
    assert.equal(await page.locator('#accept-right').count(), 0);
    assert.equal(await page.locator('#merge-save').count(), 0);
    assert.equal(await page.locator('#merge-apply').count(), 0);
    assert.match(
      await page.locator('.review-commit').innerText(),
      /1111111 · Merge branch feature\/merge-work into main/,
    );
    await clearPosted(page);
    await page.locator('#merge-close').click();
    assert.deepEqual(await posted(page), [{ type: 'close' }]);

    await send(page, { type: 'locale', locale: 'zh' });
    assert.match(await page.locator('.window-title').innerText(), /合并结果查看/);
    assert.match(
      await page.locator('.header-left .changes-from').innerText(),
      /第一父提交\s+2222222/,
    );
    assert.match(await page.locator('.header-center').innerText(), /合并结果/);
    assert.match(await page.locator('.toolbar-label').innerText(), /合并结果查看/);
    assert.equal(await page.locator('.merge-summary').innerText(), '只读：合并结果');
    assert.equal(await page.locator('#merge-close').innerText(), '关闭');

    const binary = historyReviewFixture();
    binary.binary = true;
    binary.leftText = '';
    binary.rightText = '';
    binary.baseText = '';
    await send(page, { type: 'init', state: binary });
    assert.equal(await page.locator('.merge-app.review-mode').count(), 1);
    assert.equal(await page.locator('#center-code').count(), 0);
    assert.equal(await page.locator('.binary-title').innerText(), 'Binary file');
    assert.equal(await page.locator('#merge-close').count(), 1);
    assert.equal(errors.length, 0);
    await browser.close();
  });
}

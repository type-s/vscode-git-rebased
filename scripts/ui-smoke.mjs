import assert from 'node:assert/strict';
import { openHarness as rawOpenHarness, conflictFixture, mergeFixture, remotesFixture, remotesNoOriginFixture, remotesMultiRepoFixture } from '../test/ui/fixtures.mjs';
import { runGitViewTests } from '../test/ui/gitview-ui-tests.mjs';
import { runHistoryTests } from '../test/ui/history-ui-tests.mjs';
import { runBranchesTests } from '../test/ui/branches-ui-tests.mjs';

const openBrowsers = [];
async function openHarness(...args) {
  const h = await rawOpenHarness(...args);
  openBrowsers.push(h.browser);
  return h;
}

const results = [];
async function test(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  ok  ${name}`);
  } catch (error) {
    results.push({ name, ok: false, error });
    console.error(`FAIL  ${name}\n${error.stack || error}`);
  } finally {
    while (openBrowsers.length) {
      await openBrowsers.pop().close().catch(() => {});
    }
  }
}

async function posted(page) {
  return page.evaluate(() => window.__posted.slice());
}
async function clearPosted(page) {
  await page.evaluate(() => { window.__posted.length = 0; });
}
async function send(page, message) {
  await page.evaluate((m) => window.__send(m), message);
  await page.waitForTimeout(60);
}

// ---------------------------------------------------------------------------
// Conflicts dialog
// ---------------------------------------------------------------------------

await test('conflicts: renders rows, selection and badges', async () => {
  const { browser, page, errors } = await openHarness('conflicts');
  await send(page, { type: 'init', locale: 'en', state: conflictFixture(true), showResolvedFiles: true });
  const summary = await page.locator('.op-summary').innerText();
  assert.match(summary, /Merging branch jb\/updates into branch jb\/feature/);
  const unresolved = await page.locator('.file-row:not(.resolved)').count();
  const resolved = await page.locator('.file-row.resolved').count();
  assert.equal(unresolved, 2);
  assert.equal(resolved, 1);
  assert.equal(await page.locator('.file-row.selected').getAttribute('data-path'), 'src/main/snapshotting/add.md');
  const badges = await page.locator('.conflict-badge').allInnerTexts();
  assert.deepEqual(badges, ['0/4', '1/2', '1/1']);
  assert.equal(await page.locator('#conflicts-finish').isDisabled(), true);
  assert.equal(await page.locator('#conflicts-resolve').isDisabled(), false);
  assert.equal(errors.length, 0);
  await browser.close();
});

await test('conflicts: accept buttons post actions', async () => {
  const { browser, page } = await openHarness('conflicts');
  await send(page, { type: 'init', locale: 'en', state: conflictFixture(false), showResolvedFiles: true });
  await clearPosted(page);
  await page.locator('.file-row').nth(1).click();
  await page.locator('.file-row').nth(1).locator('.row-accept[data-side="left"]').click();
  await page.locator('.file-row').nth(1).locator('.row-accept[data-side="right"]').click();
  const msgs = await posted(page);
  assert.deepEqual(msgs, [
    { type: 'acceptSide', path: 'src/main/snapshotting/mv.md', side: 'left' },
    { type: 'acceptSide', path: 'src/main/snapshotting/mv.md', side: 'right' },
  ]);
  // Resolved rows expose a hover/selected Revert action and context menu.
  const state = conflictFixture(true);
  await send(page, { type: 'update', state });
  await page.locator('.file-row.resolved').click();
  assert.equal(await page.locator('#conflicts-resolve').isDisabled(), true);
  await clearPosted(page);
  await page.locator('.file-row.resolved .row-revert').click();
  assert.deepEqual(await posted(page), [
    { type: 'revertResolution', path: 'src/main/snapshotting/notes.md' },
  ]);
  await browser.close();
});

await test('conflicts: complete state enables Accept and Finish and posts', async () => {
  const { browser, page } = await openHarness('conflicts');
  const done = conflictFixture(true);
  done.unresolved = [];
  done.resolved = [done.resolved[0]];
  done.resolved[0] = { ...done.resolved[0] };
  done.canFinish = true;
  done.canResolveAllSimple = false;
  await send(page, { type: 'init', locale: 'en', state: done, showResolvedFiles: true });
  assert.equal(await page.locator('.complete-banner').count(), 1);
  assert.equal(await page.locator('#conflicts-finish').isDisabled(), false);
  await clearPosted(page);
  await page.locator('#conflicts-finish').click();
  assert.deepEqual(await posted(page), [{ type: 'acceptAndFinish' }]);
  await browser.close();
});

await test('conflicts: view options toggle resolved files, context menu, abort', async () => {
  const { browser, page } = await openHarness('conflicts');
  await send(page, { type: 'init', locale: 'en', state: conflictFixture(true), showResolvedFiles: true });
  await page.locator('#view-options').click();
  const menuItems = await page.locator('.popover .menu-item').allInnerTexts();
  assert.equal(menuItems.length, 4);
  assert.match(menuItems[0], /Show Resolved Files/);
  assert.match(menuItems[3], /Abort Merge/);
  // Escape closes the menu.
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.popover').count(), 0);
  // Toggle show resolved off.
  await page.locator('#view-options').click();
  await page.locator('.popover .menu-item').nth(0).click();
  assert.equal(await page.locator('.file-row.resolved').count(), 0);
  // Row context menu on resolved file (re-enable first through state? resolved hidden now) -> unresolved row.
  const row = page.locator('.file-row').first();
  await row.click({ button: 'right' });
  const ctxItems = await page.locator('.popover .menu-item').allInnerTexts();
  assert.ok(ctxItems.some((t) => /Resolve Manually/.test(t)));
  assert.ok(ctxItems.some((t) => /Accept Yours/.test(t)));
  assert.ok(ctxItems.some((t) => /Reveal in File Manager/.test(t)));
  await page.keyboard.press('Escape');
  // Abort posts action.
  await page.locator('#view-options').click();
  await clearPosted(page);
  await page.locator('.popover .menu-item').nth(3).click();
  assert.deepEqual(await posted(page), [{ type: 'abort' }]);
  await browser.close();
});

await test('conflicts: double click resolve, close, keyboard navigation, locale switch', async () => {
  const { browser, page } = await openHarness('conflicts');
  await send(page, { type: 'init', locale: 'en', state: conflictFixture(false), showResolvedFiles: true });
  await clearPosted(page);
  await page.locator('.file-row').nth(2).dblclick();
  assert.deepEqual((await posted(page)).at(-1), {
    type: 'resolveManually',
    path: 'src/main/snapshotting/notes.md',
  });
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  assert.deepEqual((await posted(page)).at(-1), {
    type: 'resolveManually',
    path: 'src/main/snapshotting/mv.md',
  });
  await page.locator('#conflicts-close').click();
  assert.deepEqual((await posted(page)).at(-1), { type: 'close' });
  // Locale switch to Chinese.
  await send(page, { type: 'locale', locale: 'zh' });
  assert.match(await page.locator('.op-summary').innerText(), /正在将分支 jb\/updates 合并到分支 jb\/feature/);
  assert.match(await page.locator('.section-title').first().innerText(), /未解决/);
  assert.equal(await page.locator('#conflicts-resolve').innerText(), '手动解决');
  assert.match(await page.locator('.table-head').innerText(), /你的版本（jb\/feature）/);
  // Update with complete state in Chinese.
  const st = conflictFixture(false);
  st.unresolved = [];
  st.resolved = [st.unresolved[0] ?? { ...st.unresolved[0] }];
  st.canFinish = true;
  await send(page, { type: 'update', state: st });
  await send(page, { type: 'notice', notice: { level: 'error', message: '测试错误' } });
  assert.equal(await page.locator('.toast-error').innerText().then((t) => t.includes('测试错误')), true);
  await browser.close();
});

console.log('\nConflicts tests finished. Merge tests next...');

// ---------------------------------------------------------------------------
// Merge Revisions window
// ---------------------------------------------------------------------------

async function placeCaret(page, needle, col = 'end') {
  await page.evaluate(({ needle, col }) => {
    const code = document.getElementById('center-code');
    const cells = [...code.querySelectorAll('.result-cell[data-line-index]')];
    const cell = cells.find((c) => (c.textContent || '').includes(needle));
    if (!cell) throw new Error('cell not found: ' + needle);
    code.focus();
    const textNode = cell.firstChild && cell.firstChild.nodeType === Node.TEXT_NODE ? cell.firstChild : null;
    const range = document.createRange();
    if (textNode) {
      const offset = col === 'end' ? textNode.length : col;
      range.setStart(textNode, Math.min(offset, textNode.length));
    } else {
      range.setStart(cell, 0);
    }
    range.collapse(true);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  }, { needle, col });
}

async function saveAndGet(page) {
  await clearPosted(page);
  await page.locator('#merge-save').click();
  await page.waitForTimeout(60);
  const msgs = await posted(page);
  const save = msgs.filter((m) => m.type === 'save').at(-1);
  assert.ok(save, 'expected a save message, got ' + JSON.stringify(msgs));
  return save;
}

async function initMerge(page, overrides = {}) {
  const init = { ...mergeFixture(), ...overrides };
  await send(page, { type: 'init', state: init });
}

await test('merge: initial layout, summary, controls and collapse', async () => {
  const { browser, page, errors } = await openHarness('merge');
  await initMerge(page);
  assert.match(await page.locator('.window-title').innerText(), /Merge Revisions for \/Users\/idea\/IdeaProjects\/demo\/demo\/configure\.py/);
  assert.equal(await page.locator('.merge-summary').innerText(), '11 changes. 3 conflicts.');
  assert.equal(await page.locator('#magic-btn').isDisabled(), false);
  assert.equal(await page.locator('#apply-all').isDisabled(), false);
  assert.equal(await page.locator('#accept-left').isDisabled(), false);
  assert.equal(await page.locator('.collapsed-cell[data-run-key]').count(), 2);
  const collapsedLabels = await page.locator('.collapsed-label').allInnerTexts();
  assert.deepEqual(collapsedLabels, ['13 unchanged lines', '7 unchanged lines']);
  // Header labels.
  assert.match(await page.locator('.header-left').innerText(), /Changes from\s*jb\/feature/);
  assert.match(await page.locator('.header-right').innerText(), /Changes from\s*jb\/updates/);
  // Gutter controls exist on both sides for conflicts.
  assert.equal(await page.locator('button.g-btn[data-block-id="3"][data-side="left"][data-action="accept"]').count(), 1);
  assert.equal(await page.locator('button.g-btn[data-block-id="3"][data-side="right"][data-action="ignore"]').count(), 1);
  // Pending conflict result cell is highlighted as conflict.
  const cls = await page.evaluate(() => {
    const cells = [...document.querySelectorAll('#center-code .result-cell')];
    const c = cells.find((x) => x.textContent.includes('if key == "--dry-run":'));
    return c ? c.className : '';
  });
  assert.match(cls, /hl-conflict/);
  assert.equal(errors.length, 0);
  await browser.close();
});

await test('merge: apply non-conflicting changes (all / left / right)', async () => {
  const { browser, page } = await openHarness('merge');
  await initMerge(page);
  await page.locator('#apply-all').click();
  await page.waitForTimeout(50);
  assert.equal(await page.locator('#apply-all').isDisabled(), true);
  assert.equal(await page.locator('#apply-left').isDisabled(), true);
  assert.equal(await page.locator('#apply-right').isDisabled(), true);
  assert.equal(await page.locator('.merge-summary').innerText(), '11 changes. 3 conflicts.');
  const all = await saveAndGet(page);
  const lines = all.resultLines;
  assert.ok(lines.includes('    # Left branch: bootstrap defaults first.'));
  assert.ok(lines.includes('    verbose = True  # enabled by default'));
  assert.ok(lines.includes('            seen_force = True'));
  assert.ok(lines.includes('    cache_ttl = 7200  # left: keep entries for two hours'));
  assert.ok(lines.includes('    cache_size = 256  # right: larger cache'));
  assert.ok(lines.includes('        if key == "--dry-run":'), 'unresolved conflict keeps base line');
  assert.ok(lines.includes('    return settings'), 'unresolved return conflict keeps base');

  // Left only
  await initMerge(page);
  await page.locator('#apply-left').click();
  const left = await saveAndGet(page);
  assert.ok(left.resultLines.includes('    # Left branch: bootstrap defaults first.'));
  assert.ok(left.resultLines.includes('    cache_ttl = 7200  # left: keep entries for two hours'));
  assert.ok(!left.resultLines.includes('    verbose = True  # enabled by default'));
  assert.ok(!left.resultLines.includes('    cache_size = 256  # right: larger cache'));
  assert.equal(await page.locator('#apply-left').isDisabled(), true);
  assert.equal(await page.locator('#apply-right').isDisabled(), false);

  // Right only
  await initMerge(page);
  await page.locator('#apply-right').click();
  const right = await saveAndGet(page);
  assert.ok(!right.resultLines.includes('    # Left branch: bootstrap defaults first.'));
  assert.ok(right.resultLines.includes('            seen_force = True'));
  assert.ok(right.resultLines.includes('    cache_size = 256  # right: larger cache'));
  assert.ok(!right.resultLines.includes('    verbose = True  # enabled by default'));
  await browser.close();
});

await test('merge: resolve simple conflicts with magic wand', async () => {
  const { browser, page } = await openHarness('merge');
  await initMerge(page);
  assert.equal(await page.locator('#magic-btn').isDisabled(), false);
  await page.locator('#magic-btn').click();
  assert.equal(await page.locator('.merge-summary').innerText(), '11 changes. 2 conflicts.');
  assert.equal(await page.locator('#magic-btn').isDisabled(), true);
  const save = await saveAndGet(page);
  assert.ok(save.resultLines.includes('    # Parse the optional command line flags carefully.'));
  await browser.close();
});

await test('merge: gutter controls accept, ignore, manual edit, undo/redo, apply', async () => {
  const { browser, page } = await openHarness('merge');
  await initMerge(page);
  // Apply with unresolved conflicts shows toast and does not post.
  await clearPosted(page);
  await page.locator('#merge-apply').click();
  await page.waitForTimeout(60);
  assert.equal((await posted(page)).filter((m) => m.type === 'apply').length, 0);
  assert.match(await page.locator('.toast-warning').innerText(), /3 unresolved conflicts/);

  // Accept left for block 3, ignore both sides for block 7, resolve simple.
  await page.locator('button.g-btn[data-block-id="3"][data-side="left"][data-action="accept"]').click();
  assert.equal(await page.locator('.merge-summary').innerText(), '11 changes. 2 conflicts.');
  await page.locator('button.g-btn[data-block-id="7"][data-side="left"][data-action="ignore"]').click();
  assert.equal(await page.locator('.merge-summary').innerText(), '11 changes. 2 conflicts.');
  await page.locator('button.g-btn[data-block-id="7"][data-side="right"][data-action="ignore"]').click();
  assert.equal(await page.locator('.merge-summary').innerText(), '11 changes. 1 conflict.');
  await page.locator('#magic-btn').click();
  assert.equal(await page.locator('.merge-summary').innerText(), '11 changes. 0 conflicts.');
  assert.equal(await page.locator('#accept-left').isDisabled(), true);
  assert.equal(await page.locator('#accept-right').isDisabled(), true);

  // Manual edit: change "timeout = 30" to "timeout = 45".
  await placeCaret(page, 'timeout = 30');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  await page.keyboard.type('45');
  // Add a new line after timeout and type into it (Enter + auto-indent).
  await placeCaret(page, 'timeout = 45');
  await page.keyboard.press('Enter');
  await page.keyboard.type('extra = True');
  // Undo the typing burst, then redo it.
  await page.keyboard.press('Meta+z');
  assert.equal(await page.locator('#center-code').innerText().then((t) => t.includes('extra = True')), false);
  await page.keyboard.press('Meta+Shift+z');
  assert.equal(await page.locator('#center-code').innerText().then((t) => t.includes('extra = True')), true);

  await clearPosted(page);
  await page.locator('#merge-apply').click();
  await page.waitForTimeout(80);
  const apply = (await posted(page)).filter((m) => m.type === 'apply').at(-1);
  assert.ok(apply, 'expected apply message');
  assert.ok(apply.resultLines.includes('    timeout = 45'));
  assert.ok(apply.resultLines.includes('    extra = True'));
  assert.ok(apply.resultLines.includes('        if key in ("--dry-run", "--simulate"):'), 'left accepted');
  assert.ok(apply.resultLines.includes('    return settings'), 'ignored conflict keeps base');
  assert.ok(apply.resultLines.includes('    # Parse the optional command line flags carefully.'), 'simple merged');
  assert.ok(apply.savedState && apply.savedState.units.length > 0);
  await browser.close();
});

await test('merge: editing a conflict resolves it, backspace joins lines, select all', async () => {
  const { browser, page } = await openHarness('merge');
  await initMerge(page);
  // Manual edit of the pending dry-run conflict resolves one conflict.
  await placeCaret(page, 'if key == "--dry-run":');
  await page.keyboard.type('  # edited');
  assert.equal(await page.locator('.merge-summary').innerText(), '11 changes. 2 conflicts.');
  const cls = await page.evaluate(() => {
    const cells = [...document.querySelectorAll('#center-code .result-cell')];
    const c = cells.find((x) => x.textContent.includes('# edited'));
    return c ? c.className : '';
  });
  assert.match(cls, /hl-manual/);
  // Undo restores the unresolved conflict.
  await page.keyboard.press('Meta+z');
  assert.equal(await page.locator('.merge-summary').innerText(), '11 changes. 3 conflicts.');
  await page.keyboard.press('Meta+Shift+z');
  assert.equal(await page.locator('.merge-summary').innerText(), '11 changes. 2 conflicts.');

  // Backspace at the start of an equal line joins it with the previous result line.
  await placeCaret(page, 'settings = load_settings()', 0);
  await page.keyboard.press('Backspace');
  const cellsText = await page.locator('#center-code').innerText();
  assert.match(cellsText, /def configure\(options\): +settings = load_settings\(\)/);
  // Select all + copy then replace selection by typing.
  await page.keyboard.press('Meta+a');
  const selText = await page.evaluate(() => window.getSelection().toString());
  assert.match(selText, /def configure\(options\): +settings = load_settings\(\)/);
  await page.keyboard.type('X');
  assert.equal(await page.locator('#center-code').innerText(), 'X');
  // Undo restores the full multi-line result, redo brings back the single line.
  await page.keyboard.press('Meta+z');
  assert.match(await page.locator('#center-code').innerText(), /def configure\(options\):/);
  await page.keyboard.press('Meta+Shift+z');
  assert.equal(await page.locator('#center-code').innerText(), 'X');
  const save = await saveAndGet(page);
  assert.deepEqual(save.resultLines, ['X']);
  await browser.close();
});

await test('merge: collapse expand, toolbar toggle, settings menu, details popover', async () => {
  const { browser, page } = await openHarness('merge');
  await initMerge(page);
  const before = await page.locator('#center-code .result-cell').count();
  await page.locator('.collapsed-cell[data-run-key]').first().click();
  const after = await page.locator('#center-code .result-cell').count();
  assert.equal(after, before + 13 - 1);
  assert.deepEqual(await page.locator('.collapsed-label').allInnerTexts(), ['7 unchanged lines']);
  // Turn collapse off: the second run expands too.
  await page.locator('#collapse-btn').click();
  assert.equal(await page.locator('.collapsed-cell[data-run-key]').count(), 0);
  // Turn it back on: the first run stays expanded, the second collapses.
  await page.locator('#collapse-btn').click();
  assert.equal(await page.locator('.collapsed-cell[data-run-key]').count(), 1);
  // Settings menu shows checked items.
  await page.locator('.merge-toolbar .icon-btn').last().click();
  const items = await page.locator('.popover .menu-item').allInnerTexts();
  assert.ok(items.some((t) => /Collapse Unchanged Fragments/.test(t)));
  assert.ok(items.some((t) => /Synchronize Scrolling/.test(t)));
  await page.keyboard.press('Escape');
  // Details popover.
  await page.locator('.header-left .show-details').click();
  const details = await page.locator('.details-popover').innerText();
  assert.match(details, /Left side — jb\/feature/);
  assert.match(details, /Allen Zhang/);
  assert.match(details, /feature: bootstrap defaults and verbose mode/);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.details-popover').count(), 0);
  await browser.close();
});

await test('merge: context menu actions, compare clipboard, blame', async () => {
  const { browser, page } = await openHarness('merge');
  await initMerge(page);
  // Right click the dry-run conflict result cell.
  await page.evaluate(() => {
    const cells = [...document.querySelectorAll('#center-code .result-cell')];
    const cell = cells.find((c) => c.textContent.includes('if key == "--dry-run":'));
    const rect = cell.getBoundingClientRect();
    cell.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: rect.left + 20, clientY: rect.top + 8 }));
  });
  const items = await page.locator('.popover .menu-item').allInnerTexts();
  for (const expected of ['Accept Left Side', 'Accept Right Side', 'Resolve using Left', 'Resolve using Right', 'Ignore', 'Revert Change', 'Compare with Clipboard', 'Annotate with Git Blame', 'Collapse Unchanged Fragments', 'Synchronize Scrolling']) {
    assert.ok(items.some((t) => t.includes(expected)), `missing menu item ${expected}`);
  }
  // Compare with clipboard posts the result lines.
  await clearPosted(page);
  await page.locator('.popover .menu-item', { hasText: 'Compare with Clipboard' }).click();
  const cmp = (await posted(page)).find((m) => m.type === 'compareClipboard');
  assert.ok(cmp && cmp.resultLines.includes('def configure(options):'));

  // Blame request and response popover.
  await page.evaluate(() => {
    const cells = [...document.querySelectorAll('#center-code .result-cell')];
    const cell = cells.find((c) => c.textContent.includes('if key == "--dry-run":'));
    const rect = cell.getBoundingClientRect();
    cell.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: rect.left + 20, clientY: rect.top + 8 }));
  });
  await clearPosted(page);
  await page.locator('.popover .menu-item', { hasText: 'Annotate with Git Blame' }).click();
  await page.waitForTimeout(60);
  const blame = (await posted(page)).find((m) => m.type === 'blame');
  assert.ok(blame, 'expected blame request');
  assert.equal(blame.side, 'left');
  assert.match(await page.locator('.blame-popover').innerText(), /Loading blame/);
  await send(page, { type: 'blameResult', requestId: blame.requestId, info: { line: blame.line, commit: 'abc1234', author: 'Allen Zhang', date: '2026-12-14T10:21:00+08:00', subject: 'feature: bootstrap' } });
  const blameText = await page.locator('.blame-popover').innerText();
  assert.match(blameText, /Git Blame/);
  assert.match(blameText, /abc1234/);
  assert.match(blameText, /Allen Zhang/);
  await page.keyboard.press('Escape');

  // Resolve using Right via context menu.
  await page.evaluate(() => {
    const cells = [...document.querySelectorAll('#center-code .result-cell')];
    const cell = cells.find((c) => c.textContent.includes('if key == "--dry-run":'));
    const rect = cell.getBoundingClientRect();
    cell.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: rect.left + 20, clientY: rect.top + 8 }));
  });
  await page.locator('.popover .menu-item', { hasText: 'Resolve using Right' }).click();
  assert.equal(await page.locator('.merge-summary').innerText(), '11 changes. 2 conflicts.');
  const save = await saveAndGet(page);
  assert.ok(save.resultLines.includes('        if key == "--dry-run" or key == "--check":'));
  await browser.close();
});

await test('merge: accept left/right footer buttons, auto-apply option', async () => {
  const { browser, page } = await openHarness('merge');
  await initMerge(page);
  await page.locator('#accept-right').click();
  assert.equal(await page.locator('.merge-summary').innerText(), '11 changes. 0 conflicts.');
  const save = await saveAndGet(page);
  assert.ok(save.resultLines.includes('        if key == "--dry-run" or key == "--check":'));
  assert.ok(save.resultLines.includes('    return dict(settings)'));

  await initMerge(page, { options: { autoApplyNonConflicting: true, collapseUnchangedFragments: true, synchronizeScrolling: true, tabSize: 4 } });
  assert.equal(await page.locator('#apply-all').isDisabled(), true);
  const save2 = await saveAndGet(page);
  assert.ok(save2.resultLines.includes('    verbose = True  # enabled by default'));
  assert.ok(save2.resultLines.includes('    cache_size = 256  # right: larger cache'));
  await browser.close();
});

await test('merge: JetBrains accept shortcuts operate on the block at the caret', async () => {
  const { browser, page } = await openHarness('merge');
  await initMerge(page);
  await placeCaret(page, 'if key == "--dry-run":');
  await page.keyboard.press('Control+Alt+ArrowRight');
  assert.equal(await page.locator('.merge-summary').innerText(), '11 changes. 2 conflicts.');
  let save = await saveAndGet(page);
  assert.ok(save.resultLines.includes('        if key in ("--dry-run", "--simulate"):'));
  await placeCaret(page, 'return settings');
  await page.keyboard.press('Control+Alt+ArrowLeft');
  assert.equal(await page.locator('.merge-summary').innerText(), '11 changes. 1 conflict.');
  save = await saveAndGet(page);
  assert.ok(save.resultLines.includes('    return dict(settings)'));
  await browser.close();
});

await test('merge: restores a saved partial session from InitState', async () => {
  const { browser, page } = await openHarness('merge');
  const fixture = mergeFixture();
  // Accept left for block 3 (dry-run conflict) via the same structure the host persists.
  const savedState = {
    choices: [
      { id: 0, leftChoice: 'pending', rightChoice: 'ignored', simpleMerged: false, manual: false },
      { id: 1, leftChoice: 'pending', rightChoice: 'pending', simpleMerged: false, manual: false },
      { id: 2, leftChoice: 'pending', rightChoice: 'pending', simpleMerged: false, manual: false },
      { id: 3, leftChoice: 'accepted', rightChoice: 'ignored', simpleMerged: false, manual: false },
      { id: 4, leftChoice: 'ignored', rightChoice: 'pending', simpleMerged: false, manual: false },
      { id: 5, leftChoice: 'pending', rightChoice: 'ignored', simpleMerged: false, manual: false },
      { id: 6, leftChoice: 'ignored', rightChoice: 'pending', simpleMerged: false, manual: false },
      { id: 7, leftChoice: 'accepted', rightChoice: 'ignored', simpleMerged: false, manual: false },
    ],
    units: null,
  };
  // Build units from a first run by applying the same choices there, then feed them back.
  await initMerge(page);
  await page.locator('button.g-btn[data-block-id="3"][data-side="left"][data-action="accept"]').click();
  const saved = await saveAndGet(page);
  assert.ok(saved.savedState);
  await initMerge(page, { savedState: saved.savedState });
  assert.equal(await page.locator('.merge-summary').innerText(), '11 changes. 2 conflicts.');
  assert.match(await page.locator('#center-code').innerText(), /if key in \("--dry-run", "--simulate"\):/);
  const acceptBtn = page.locator('button.g-btn[data-block-id="3"][data-side="left"][data-action="accept"]');
  assert.match(await acceptBtn.getAttribute('class'), /is-active/);
  void fixture; void savedState;
  await browser.close();
});

await test('merge: chinese locale, binary mode', async () => {
  const { browser, page } = await openHarness('merge');
  await initMerge(page, { locale: 'zh' });
  assert.match(await page.locator('.window-title').innerText(), /合并修订：\/Users\/idea/);
  assert.match(await page.locator('.merge-summary').innerText(), /11 处更改，3 处冲突。/);
  assert.match(await page.locator('.toolbar-label').innerText(), /应用非冲突更改：/);
  assert.equal(await page.locator('#merge-apply').innerText(), '应用更改');
  assert.equal(await page.locator('#accept-left').innerText(), '接受左侧');
  assert.match(await page.locator('.header-left').innerText(), /来自\s*jb\/feature\s*的更改/);
  assert.match(await page.locator('.header-left .show-details').innerText(), /显示详细信息/);
  // Locale switch at runtime to English.
  await send(page, { type: 'locale', locale: 'en' });
  assert.equal(await page.locator('#merge-apply').innerText(), 'Apply Changes');
  assert.equal(await page.locator('.merge-summary').innerText(), '11 changes. 3 conflicts.');

  // Binary mode.
  await initMerge(page, { binary: true, leftText: '', rightText: '', baseText: '', leftStatus: 'modified', rightStatus: 'deleted' });
  assert.match(await page.locator('.binary-title').innerText(), /Binary File Conflict/);
  assert.equal(await page.locator('#merge-apply').isDisabled(), true);
  await page.locator('.binary-option').nth(1).click();
  assert.equal(await page.locator('#merge-apply').isDisabled(), false);
  assert.match(await page.locator('.binary-status').innerText(), /Right version selected/);
  await clearPosted(page);
  await page.locator('#merge-apply').click();
  assert.deepEqual(await posted(page), [{ type: 'applyBinary', side: 'right' }]);
  await browser.close();
});


// ---------------------------------------------------------------------------
// Git Remotes dialog
// ---------------------------------------------------------------------------

async function initRemotes(page, state, locale = 'en') {
  await send(page, { type: 'init', locale, state });
}

function rowTexts(page) {
  return page.locator('.remotes-row').evaluateAll((rows) =>
    rows.map((row) => ({
      kind: row.dataset.kind,
      name: row.querySelector('.name-cell')?.textContent ?? '',
      url: row.querySelector('.url-cell')?.textContent ?? '',
      selected: row.classList.contains('selected'),
    })),
  );
}

await test('remotes: renders single repository, sorting and selection states', async () => {
  const { browser, page, errors } = await openHarness('remotes');
  await initRemotes(page, remotesFixture());
  assert.equal(await page.locator('.window-title').innerText(), 'Git Remotes');
  assert.deepEqual(await page.locator('.remotes-th').allInnerTexts(), ['Name', 'URL']);
  const rows = await rowTexts(page);
  assert.deepEqual(
    rows.map((r) => r.name),
    ['origin', 'mirror', 'upstream'],
  );
  assert.equal(rows[0].url, 'https://github.com/example/intellij-platform.git');
  assert.equal(rows[0].selected, false);
  assert.equal(await page.locator('#remotes-add').isDisabled(), false);
  assert.equal(await page.locator('#remotes-remove').isDisabled(), true);
  assert.equal(await page.locator('#remotes-edit').isDisabled(), true);
  await page.locator('.remotes-row[data-name="mirror"]').click();
  assert.equal(await page.locator('#remotes-remove').isDisabled(), false);
  assert.equal(await page.locator('#remotes-edit').isDisabled(), false);
  assert.equal((await rowTexts(page)).find((r) => r.name === 'mirror').selected, true);
  await clearPosted(page);
  await page.locator('#remotes-ok').click();
  assert.deepEqual(await posted(page), [{ type: 'close' }]);
  assert.equal(errors.length, 0);
  await browser.close();
});

await test('remotes: add flow with validation, URL check, retry and fetch warning', async () => {
  const { browser, page } = await openHarness('remotes');
  const state = remotesFixture();
  await initRemotes(page, state);
  await clearPosted(page);
  await page.locator('#remotes-add').click();
  assert.equal(await page.locator('.modal-title').innerText(), 'Define Remote');
  assert.match(await page.locator('.modal-repo-line').innerText(), /Repository: intellij-platform/);
  assert.equal(await page.locator('#remote-name-input').inputValue(), '', 'origin exists, so no proposed name');
  assert.equal(await page.locator('#remote-url-input').inputValue(), '');
  assert.equal(await page.locator('#remote-fetch-input').isChecked(), true);
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'remote-name-input');

  // Empty validation.
  await page.locator('#define-ok').click();
  assert.deepEqual(await page.locator('.field-error').allInnerTexts(), [
    'Remote name must not be empty.',
    'Remote URL must not be empty.',
  ]);
  assert.equal((await posted(page)).length, 0);
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'remote-name-input');

  // Invalid and duplicate names.
  await page.locator('#remote-name-input').fill('bad name');
  await page.locator('#remote-url-input').fill('https://github.com/me/fork.git');
  await page.locator('#define-ok').click();
  assert.match(await page.locator('.field-error').innerText(), /not a valid Git reference name/);
  await page.locator('#remote-name-input').fill('upstream');
  await page.locator('#define-ok').click();
  assert.match(await page.locator('.field-error').innerText(), /Remote "upstream" already exists\./);

  // Valid input triggers URL access check.
  await page.locator('#remote-name-input').fill('fork');
  await page.locator('#define-ok').click();
  await page.waitForTimeout(40);
  let msgs = await posted(page);
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].type, 'checkUrl');
  assert.equal(msgs[0].repoRoot, state.repos[0].root);
  assert.equal(msgs[0].url, 'https://github.com/me/fork.git');
  assert.equal(await page.locator('#remote-name-input').isDisabled(), true);
  assert.equal(await page.locator('#define-ok').isDisabled(), true);
  assert.equal(await page.locator('.define-card .input-spinner').count(), 1);
  assert.match(await page.locator('.define-card .modal-busy').innerText(), /Checking URL access/);

  // URL check fails: error is shown, OK becomes enabled for a second try.
  await send(page, { type: 'urlCheckResult', requestId: msgs[0].requestId, ok: false, error: 'fatal: repository not found' });
  assert.match(await page.locator('.url-check-error').innerText(), /fatal: repository not found/);
  assert.match(await page.locator('.field-hint').innerText(), /Click OK again to use this URL anyway/);
  assert.equal(await page.locator('#define-ok').isDisabled(), false);
  assert.equal(await page.locator('#remote-name-input').isDisabled(), false);

  // Second OK skips the URL re-check and submits the add.
  await page.locator('#define-ok').click();
  await page.waitForTimeout(40);
  msgs = await posted(page);
  assert.equal(msgs.filter((m) => m.type === 'checkUrl').length, 1);
  const add = msgs.find((m) => m.type === 'addRemote');
  assert.ok(add, 'expected addRemote message');
  assert.equal(add.name, 'fork');
  assert.equal(add.url, 'https://github.com/me/fork.git');
  assert.equal(add.fetch, true);
  assert.equal(add.repoRoot, state.repos[0].root);
  assert.equal(await page.locator('#define-cancel').isDisabled(), true);
  assert.match(await page.locator('.define-card .modal-busy').innerText(), /Saving remote/);

  // Host error keeps the modal open with a banner.
  await send(page, { type: 'operationResult', requestId: add.requestId, ok: false, error: 'remote fork already exists.' });
  assert.match(await page.locator('.define-card .modal-error-banner').innerText(), /Could not add remote: remote fork already exists\./);
  assert.equal(await page.locator('#define-ok').isDisabled(), false);
  assert.equal(await page.locator('#define-cancel').isDisabled(), false);
  // Typing clears the top error banner.
  await page.locator('#remote-url-input').fill('https://github.com/me/fork2.git');
  assert.equal(await page.locator('.define-card .modal-error-banner').count(), 0);

  // Successful add with a fetch warning.
  await page.locator('#define-ok').click();
  await page.waitForTimeout(30);
  msgs = await posted(page);
  const check2 = msgs.at(-1);
  assert.equal(check2.type, 'checkUrl');
  await send(page, { type: 'urlCheckResult', requestId: check2.requestId, ok: true });
  msgs = await posted(page);
  const add2 = msgs.at(-1);
  assert.equal(add2.type, 'addRemote');
  const updated = remotesFixture();
  updated.repos[0].remotes.push({ name: 'fork', url: 'https://github.com/me/fork2.git' });
  await send(page, { type: 'operationResult', requestId: add2.requestId, ok: true, warning: 'fatal: unable to access remote', state: updated });
  assert.equal(await page.locator('.modal-backdrop').count(), 0);
  assert.match(await page.locator('.toast-warning').innerText(), /Remote saved, but fetching failed: fatal: unable to access remote/);
  const rows = await rowTexts(page);
  assert.deepEqual(rows.map((r) => r.name), ['origin', 'fork', 'mirror', 'upstream']);
  assert.equal(rows.find((r) => r.name === 'fork').selected, true);
  await browser.close();
});

await test('remotes: proposed origin when missing, success toast, host check ok path', async () => {
  const { browser, page } = await openHarness('remotes');
  const state = remotesNoOriginFixture();
  await initRemotes(page, state);
  assert.match(await page.locator('.remotes-empty-title').innerText(), /No remotes configured/);
  assert.equal(await page.locator('.remotes-row').count(), 0);
  assert.equal(await page.locator('#remotes-add').isDisabled(), false);
  assert.equal(await page.locator('#remotes-edit').isDisabled(), true);
  await page.locator('#remotes-add').click();
  assert.equal(await page.locator('#remote-name-input').inputValue(), 'origin');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'remote-url-input');
  await clearPosted(page);
  await page.locator('#remote-url-input').fill('https://github.com/me/demo.git');
  await page.locator('#define-ok').click();
  let msg = (await posted(page)).at(-1);
  assert.equal(msg.type, 'checkUrl');
  await send(page, { type: 'urlCheckResult', requestId: msg.requestId, ok: true });
  msg = (await posted(page)).at(-1);
  assert.equal(msg.type, 'addRemote');
  assert.equal(msg.name, 'origin');
  assert.equal(msg.fetch, true);
  const next = { repos: [{ root: state.repos[0].root, name: 'demo', remotes: [{ name: 'origin', url: 'https://github.com/me/demo.git' }] }] };
  await send(page, { type: 'operationResult', requestId: msg.requestId, ok: true, state: next });
  assert.match(await page.locator('.toast-success').innerText(), /Remote 'origin' added\./);
  assert.deepEqual((await rowTexts(page)).map((r) => r.name), ['origin']);
  await browser.close();
});

await test('remotes: edit remote prefilled, unchanged no-op, rename + URL update', async () => {
  const { browser, page } = await openHarness('remotes');
  const state = remotesFixture();
  await initRemotes(page, state);
  await clearPosted(page);
  // Unchanged edit closes immediately without any RPC.
  await page.locator('.remotes-row[data-name="origin"]').dblclick();
  assert.equal(await page.locator('.modal-title').innerText(), 'Define Remote');
  assert.equal(await page.locator('#remote-name-input').inputValue(), 'origin');
  assert.equal(await page.locator('#remote-url-input').inputValue(), 'https://github.com/example/intellij-platform.git');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'remote-url-input');
  await page.locator('#define-ok').click();
  assert.equal(await page.locator('.modal-backdrop').count(), 0);
  assert.equal((await posted(page)).length, 0);

  // Rename + URL change goes through checkUrl then updateRemote.
  await page.locator('.remotes-row[data-name="origin"]').dblclick();
  await page.locator('#remote-name-input').fill('primary');
  await page.locator('#remote-url-input').fill('https://github.com/example/primary.git');
  await page.locator('#define-ok').click();
  let msg = (await posted(page)).at(-1);
  assert.equal(msg.type, 'checkUrl');
  assert.equal(msg.url, 'https://github.com/example/primary.git');
  await send(page, { type: 'urlCheckResult', requestId: msg.requestId, ok: true });
  msg = (await posted(page)).at(-1);
  assert.equal(msg.type, 'updateRemote');
  assert.equal(msg.oldName, 'origin');
  assert.equal(msg.oldUrl, 'https://github.com/example/intellij-platform.git');
  assert.equal(msg.name, 'primary');
  assert.equal(msg.url, 'https://github.com/example/primary.git');
  assert.equal(msg.fetch, true);
  const updated = remotesFixture();
  updated.repos[0].remotes = updated.repos[0].remotes.map((r) =>
    r.name === 'origin' ? { name: 'primary', url: 'https://github.com/example/primary.git' } : r,
  );
  await send(page, { type: 'operationResult', requestId: msg.requestId, ok: true, state: updated });
  assert.match(await page.locator('.toast-success').innerText(), /Remote 'primary' updated\./);
  const rows = await rowTexts(page);
  assert.deepEqual(rows.map((r) => r.name), ['mirror', 'primary', 'upstream']);
  assert.equal(rows.find((r) => r.name === 'primary').selected, true);

  // Duplicate name validation excludes the original name of the edited remote.
  await page.locator('.remotes-row[data-name="mirror"]').dblclick();
  await page.locator('#remote-name-input').fill('upstream');
  await page.locator('#define-ok').click();
  assert.match(await page.locator('.field-error').innerText(), /Remote "upstream" already exists\./);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.modal-backdrop').count(), 0);
  await browser.close();
});

await test('remotes: remove confirmation, cancellation and errors', async () => {
  const { browser, page } = await openHarness('remotes');
  const state = remotesFixture();
  await initRemotes(page, state);
  await page.locator('.remotes-row[data-name="upstream"]').click();
  await clearPosted(page);
  await page.locator('#remotes-remove').click();
  assert.equal(await page.locator('.confirm-card .modal-title').innerText(), 'Remove Remote');
  assert.match(
    await page.locator('.confirm-message').innerText(),
    /Are you sure you want to remove remote 'upstream' \(git@github\.com:JetBrains\/intellij-community\.git\)\?/,
  );
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'confirm-cancel');
  await page.locator('#confirm-cancel').click();
  assert.equal(await page.locator('.modal-backdrop').count(), 0);
  assert.equal((await posted(page)).length, 0);

  await page.locator('#remotes-remove').click();
  await page.locator('#confirm-ok').click();
  let msg = (await posted(page)).at(-1);
  assert.equal(msg.type, 'removeRemote');
  assert.equal(msg.name, 'upstream');
  assert.match(await page.locator('.confirm-card .modal-busy').innerText(), /Removing remote 'upstream'/);
  await send(page, { type: 'operationResult', requestId: msg.requestId, ok: false, error: 'remote not found' });
  assert.match(await page.locator('.confirm-card .modal-error-banner').innerText(), /Could not remove remote: remote not found/);
  await clearPosted(page);
  await page.locator('#confirm-ok').click();
  msg = (await posted(page)).at(-1);
  const updated = remotesFixture();
  updated.repos[0].remotes = updated.repos[0].remotes.filter((r) => r.name !== 'upstream');
  await send(page, { type: 'operationResult', requestId: msg.requestId, ok: true, state: updated });
  assert.equal(await page.locator('.modal-backdrop').count(), 0);
  assert.match(await page.locator('.toast-success').innerText(), /Remote 'upstream' removed\./);
  assert.deepEqual((await rowTexts(page)).map((r) => r.name), ['origin', 'mirror']);
  assert.equal(await page.locator('#remotes-edit').isDisabled(), true);
  await browser.close();
});

await test('remotes: context menu fetch modal and errors, row menus', async () => {
  const { browser, page } = await openHarness('remotes');
  await initRemotes(page, remotesFixture());
  await clearPosted(page);
  await page.locator('.remotes-row[data-name="mirror"]').click({ button: 'right' });
  const items = await page.locator('.popover .menu-item').allInnerTexts();
  assert.deepEqual(items.map((t) => t.trim()), ['Edit Remote...', 'Fetch Remote', 'Remove Remote...']);
  await clearPosted(page);
  await page.locator('.popover .menu-item', { hasText: 'Fetch Remote' }).click();
  let msg = (await posted(page)).at(-1);
  assert.equal(msg.type, 'fetchRemote');
  assert.equal(msg.name, 'mirror');
  assert.equal(await page.locator('.fetch-card .modal-title').innerText(), 'Fetch Remote');
  assert.match(await page.locator('.fetch-card').innerText(), /Fetching 'mirror'/);
  assert.equal(await page.locator('.fetch-spinner').count(), 1);
  await send(page, { type: 'operationResult', requestId: msg.requestId, ok: false, error: 'network down' });
  assert.match(await page.locator('.fetch-card .modal-error-banner').innerText(), /Could not fetch from remote: network down/);
  await page.locator('#fetch-close').click();
  assert.equal(await page.locator('.modal-backdrop').count(), 0);

  // Successful fetch.
  await page.locator('.remotes-row[data-name="mirror"]').click({ button: 'right' });
  await clearPosted(page);
  await page.locator('.popover .menu-item', { hasText: 'Fetch Remote' }).click();
  msg = (await posted(page)).at(-1);
  await send(page, { type: 'operationResult', requestId: msg.requestId, ok: true, state: remotesFixture() });
  assert.equal(await page.locator('.modal-backdrop').count(), 0);
  assert.match(await page.locator('.toast-success').innerText(), /Fetched from 'mirror'\./);

  // Context menu on an empty area of a repository with no remotes offers Add Remote.
  await initRemotes(page, remotesMultiRepoFixture());
  await page.locator('.remotes-row.repo-row[data-root="/Users/idea/IdeaProjects/scratch"]').click({ button: 'right' });
  const repoItems = await page.locator('.popover .menu-item').allInnerTexts();
  assert.deepEqual(repoItems.map((t) => t.trim()), ['Add Remote...']);
  await page.keyboard.press('Escape');
  await browser.close();
});

await test('remotes: keyboard navigation, shortcuts, multi-repo headers, startAction and empty states', async () => {
  const { browser, page } = await openHarness('remotes');
  const state = remotesFixture();
  await initRemotes(page, state);
  await page.keyboard.press('ArrowDown');
  assert.equal((await rowTexts(page))[0].selected, true);
  await page.keyboard.press('ArrowDown');
  assert.equal((await rowTexts(page))[1].name, 'mirror');
  assert.equal((await rowTexts(page))[1].selected, true);
  await page.keyboard.press('ArrowUp');
  assert.equal((await rowTexts(page))[0].selected, true);
  // Insert opens Add, Escape cancels.
  await page.keyboard.press('Insert');
  assert.equal(await page.locator('.modal-title').innerText(), 'Define Remote');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.modal-backdrop').count(), 0);
  // Enter opens edit for the selected remote.
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('#remote-name-input').inputValue(), 'origin');
  await page.keyboard.press('Escape');
  // Delete opens remove confirmation.
  await page.keyboard.press('Delete');
  assert.equal(await page.locator('.confirm-card .modal-title').innerText(), 'Remove Remote');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.modal-backdrop').count(), 0);
  // Escape without modal closes the dialog.
  await clearPosted(page);
  await page.keyboard.press('Escape');
  assert.deepEqual(await posted(page), [{ type: 'close' }]);

  // Host startAction opens add/edit modals.
  await send(page, { type: 'startAction', action: { kind: 'add', repoRoot: state.repos[0].root } });
  assert.equal(await page.locator('.modal-title').innerText(), 'Define Remote');
  await page.keyboard.press('Escape');
  await send(page, { type: 'startAction', action: { kind: 'edit', repoRoot: state.repos[0].root, name: 'mirror' } });
  assert.equal(await page.locator('#remote-name-input').inputValue(), 'mirror');
  await page.keyboard.press('Escape');

  // Multi-repository layout.
  await initRemotes(page, remotesMultiRepoFixture());
  const rows = await rowTexts(page);
  assert.deepEqual(rows.map((r) => `${r.kind}:${r.name}`), [
    'repo:git-doc',
    'remote:origin',
    'repo:intellij-platform',
    'remote:origin',
    'remote:upstream',
    'repo:scratch',
  ]);
  assert.equal(await page.locator('.remotes-row.indented').count(), 3);
  assert.equal(await page.locator('.remotes-row.repo-row').first().locator('.repo-name').evaluate((el) => getComputedStyle(el).fontWeight), '700');
  // Repo header can be selected: only Add is enabled, double click does nothing.
  await page.locator('.remotes-row.repo-row[data-root="/Users/idea/IdeaProjects/scratch"]').click();
  assert.equal(await page.locator('#remotes-edit').isDisabled(), true);
  assert.equal(await page.locator('#remotes-remove').isDisabled(), true);
  assert.equal(await page.locator('#remotes-add').isDisabled(), false);
  await page.locator('.remotes-row.repo-row[data-root="/Users/idea/IdeaProjects/scratch"]').dblclick();
  assert.equal(await page.locator('.modal-backdrop').count(), 0);
  await page.locator('#remotes-add').click();
  assert.match(await page.locator('.modal-repo-line').innerText(), /Repository: scratch/);
  assert.equal(await page.locator('#remote-name-input').inputValue(), 'origin');
  await page.keyboard.press('Escape');

  // A non-multi repo with no remotes shows the inline empty hint.
  await initRemotes(page, remotesNoOriginFixture());
  assert.equal(await page.locator('.remotes-row').count(), 0);
  assert.match(await page.locator('.remotes-empty').innerText(), /No remotes configured/);
  await initRemotes(page, { repos: [] });
  assert.match(await page.locator('.remotes-empty').innerText(), /No Git repositories/);
  assert.equal(await page.locator('#remotes-add').isDisabled(), true);
  await browser.close();
});

await test('remotes: chinese locale and host notices', async () => {
  const { browser, page } = await openHarness('remotes');
  await initRemotes(page, remotesFixture());
  await send(page, { type: 'locale', locale: 'zh' });
  assert.equal(await page.locator('.window-title').innerText(), 'Git 远程仓库');
  assert.deepEqual(await page.locator('.remotes-th').allInnerTexts(), ['名称', 'URL']);
  assert.equal(await page.locator('#remotes-add').getAttribute('title'), '添加远程仓库 (Insert)');
  assert.equal(await page.locator('#remotes-remove').getAttribute('title'), '移除远程仓库 (Delete)');
  assert.equal(await page.locator('#remotes-ok').innerText(), '确定');
  assert.match(await page.locator('.remotes-hint').innerText(), /更改会立即生效/);
  await page.locator('#remotes-add').click();
  assert.equal(await page.locator('.modal-title').innerText(), '定义远程仓库');
  assert.match(await page.locator('.modal-repo-line').innerText(), /仓库：intellij-platform/);
  assert.equal(await page.locator('label[for="remote-name-input"]').innerText(), '名称：');
  assert.equal(await page.locator('label[for="remote-url-input"]').innerText(), 'URL：');
  assert.equal(await page.locator('#define-cancel').innerText(), '取消');
  assert.equal(await page.locator('#define-ok').innerText(), '确定');
  // Required validation message in Chinese.
  await page.locator('#remote-name-input').fill('临时 名称');
  await page.locator('#define-ok').click();
  assert.match(await page.locator('.field-error').first().innerText(), /不是有效的 Git 引用名称/);
  await page.keyboard.press('Escape');
  // Remove confirmation in Chinese.
  await page.locator('.remotes-row[data-name="upstream"]').click();
  await page.locator('#remotes-remove').click();
  assert.equal(await page.locator('.confirm-card .modal-title').innerText(), '移除远程仓库');
  assert.match(await page.locator('.confirm-message').innerText(), /确定要移除远程仓库“upstream”/);
  assert.equal(await page.locator('#confirm-cancel').innerText(), '取消');
  assert.equal(await page.locator('#confirm-ok').innerText(), '移除');
  await page.keyboard.press('Escape');
  // Host notices.
  await send(page, { type: 'notice', notice: { level: 'info', message: '测试通知' } });
  assert.match(await page.locator('.toast-info').innerText(), /测试通知/);
  // Locale switches back at runtime.
  await send(page, { type: 'locale', locale: 'en' });
  assert.equal(await page.locator('.window-title').innerText(), 'Git Remotes');
  await browser.close();
});

// ---------------------------------------------------------------------------
// Git sidebar view
// ---------------------------------------------------------------------------

await runGitViewTests({ test, openHarness, send, posted, clearPosted });

// ---------------------------------------------------------------------------
// Git history view and merge review
// ---------------------------------------------------------------------------

await runHistoryTests({ test, openHarness, send, posted, clearPosted });

// ---------------------------------------------------------------------------
// Git branches dialog
// ---------------------------------------------------------------------------

await runBranchesTests({ test, openHarness, send, posted, clearPosted });

console.log('\nAll UI smoke tests finished.');
process.exit(results.some((r) => !r.ok) ? 1 : 0);

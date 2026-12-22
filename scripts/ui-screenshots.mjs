import path from 'node:path';
import {
  openHarness,
  conflictFixture,
  mergeFixture,
  remotesFixture,
  remotesMultiRepoFixture,
  gitViewFixture,
  gitViewConflictFixture,
  gitViewOperationFixture,
  gitViewCleanFixture,
  gitViewNoRemoteFixture,
  historyFixture,
  historyMergeFilesFixture,
  historyReviewFixture,
  branchesFixture,
  rootDir,
} from '../test/ui/fixtures.mjs';

const outDir = path.join(rootDir, 'docs/images');

async function conflicts(name, theme, locale, state) {
  const { browser, page, errors } = await openHarness('conflicts', { width: 1412, height: 810, theme });
  await page.evaluate(({ locale, state }) => window.__send({ type: 'init', locale, state, showResolvedFiles: true }), { locale, state });
  await page.waitForTimeout(120);
  await page.screenshot({ path: path.join(outDir, `${name}.png`) });
  await browser.close();
  if (errors.length) console.error(name, errors);
}

async function merge(name, theme, locale, init, action) {
  const { browser, page, errors } = await openHarness('merge', { width: 1412, height: 810, theme });
  await page.evaluate((s) => window.__send({ type: 'init', state: s }), { ...init, locale });
  await page.waitForTimeout(120);
  if (action) await action(page);
  await page.waitForTimeout(150);
  await page.screenshot({ path: path.join(outDir, `${name}.png`) });
  await browser.close();
  if (errors.length) console.error(name, errors);
}

async function remotes(name, theme, locale, state, action) {
  const { browser, page, errors } = await openHarness('remotes', { width: 1100, height: 720, theme });
  await page.evaluate(({ locale, state }) => window.__send({ type: 'init', locale, state }), { locale, state });
  await page.waitForTimeout(120);
  if (action) await action(page);
  await page.waitForTimeout(150);
  await page.screenshot({ path: path.join(outDir, `${name}.png`) });
  await browser.close();
  if (errors.length) console.error(name, errors);
}

await conflicts('conflicts-dark-en', 'dark', 'en', conflictFixture(false));
await conflicts('conflicts-progress-dark-en', 'dark', 'en', conflictFixture(true));
await conflicts('conflicts-light-en', 'light', 'en', conflictFixture(false));
await conflicts('conflicts-dark-zh', 'dark', 'zh', conflictFixture(true));
await merge('merge-dark-en', 'dark', 'en', mergeFixture());
await merge('merge-light-en', 'light', 'en', mergeFixture());
await merge('merge-dark-zh', 'dark', 'zh', mergeFixture());
await merge('merge-light-zh', 'light', 'zh', mergeFixture());

await remotes('remotes-dark-en', 'dark', 'en', remotesFixture());
await remotes('remotes-dark-zh', 'dark', 'zh', remotesFixture());
await remotes('remotes-multi-dark-en', 'dark', 'en', remotesMultiRepoFixture());
await remotes('remotes-define-dark-en', 'dark', 'en', remotesFixture(), async (page) => {
  await page.locator('#remotes-add').click();
  await page.waitForTimeout(80);
});
await remotes('remotes-define-dark-zh', 'dark', 'zh', remotesFixture(), async (page) => {
  await page.locator('#remotes-add').click();
  await page.waitForTimeout(80);
});
await remotes('remotes-light-en', 'light', 'en', remotesFixture());

async function gitview(name, theme, locale, state, action) {
  const { browser, page, errors } = await openHarness('gitview', { width: 380, height: 860, theme });
  await page.evaluate(({ locale, state }) => window.__send({ type: 'init', locale, state }), { locale, state });
  await page.waitForTimeout(120);
  if (action) await action(page);
  await page.waitForTimeout(150);
  await page.screenshot({ path: path.join(outDir, `${name}.png`) });
  await browser.close();
  if (errors.length) console.error(name, errors);
}

const gitviewReady = async (page) => {
  await page.locator('.gv-row[data-path="src/utils/format.ts"]').click();
  await page.locator('#gv-message').fill('feature: add sidebar quick actions');
};

await gitview('gitview-dark-en', 'dark', 'en', gitViewFixture(), gitviewReady);
await gitview('gitview-dark-zh', 'dark', 'zh', gitViewFixture(), async (page) => {
  await page.locator('.gv-row[data-path="src/utils/format.ts"]').click();
  await page.locator('#gv-message').fill('功能：新增侧边栏快捷操作');
});
await gitview('gitview-light-en', 'light', 'en', gitViewFixture(), gitviewReady);
await gitview('gitview-conflicts-dark-en', 'dark', 'en', gitViewConflictFixture());
await gitview('gitview-operation-dark-en', 'dark', 'en', gitViewOperationFixture());
await gitview('gitview-empty-dark-en', 'dark', 'en', gitViewCleanFixture());
await gitview('gitview-noremote-dark-zh', 'dark', 'zh', gitViewNoRemoteFixture(), async (page) => {
  await page.locator('#gv-message').fill('本地提交');
});
await gitview('gitview-settings-dark-en', 'dark', 'en', gitViewFixture(), async (page) => {
  await page.locator('#gv-message').fill('feature: add sidebar quick actions');
  await page.locator('#gv-settings').click();
});
async function history(name, theme, locale, expanded) {
  const { browser, page, errors } = await openHarness('history', { width: 380, height: 720, theme });
  const state = historyFixture();
  state.repos = state.repos.slice(0, 1);
  await page.evaluate(({ locale, state }) => window.__send({ type: 'init', locale, state }), { locale, state });
  await page.waitForTimeout(120);
  if (expanded) {
    await page.locator('.hist-row[data-merge="true"]').click();
    await page.evaluate(({ hash, files }) => {
      window.__send({
        type: 'commitFiles',
        repoRoot: '/Users/idea/IdeaProjects/demo',
        hash,
        files,
      });
    }, { hash: '1'.repeat(40), files: historyMergeFilesFixture() });
    await page.waitForTimeout(120);
  }
  await page.screenshot({ path: path.join(outDir, `${name}.png`) });
  await browser.close();
  if (errors.length) console.error(name, errors);
}

async function review(name, theme, locale) {
  const { browser, page, errors } = await openHarness('merge', { width: 1200, height: 700, theme });
  const state = { ...historyReviewFixture(), locale };
  await page.evaluate((s) => window.__send({ type: 'init', state: s }), state);
  await page.waitForTimeout(150);
  await page.screenshot({ path: path.join(outDir, `${name}.png`) });
  await browser.close();
  if (errors.length) console.error(name, errors);
}

await history('history-dark-en', 'dark', 'en', true);
await history('history-dark-zh', 'dark', 'zh', true);
await review('merge-review-dark-en', 'dark', 'en');
await review('merge-review-dark-zh', 'dark', 'zh');

async function branches(name, theme, locale) {
  const { browser, page, errors } = await openHarness('branches', { width: 380, height: 760, theme });
  const state = branchesFixture();
  state.repos = state.repos.slice(0, 1);
  await page.evaluate(({ locale, state }) => window.__send({ type: 'init', locale, state }), { locale, state });
  await page.waitForTimeout(120);
  await page.screenshot({ path: path.join(outDir, `${name}.png`) });
  await browser.close();
  if (errors.length) console.error(name, errors);
}

await branches('branches-dark-en', 'dark', 'en');
await branches('branches-dark-zh', 'dark', 'zh');

console.log('docs screenshots done');

const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const cp = require('node:child_process');
const { runTests } = require('@vscode/test-electron');

function git(repo, args) {
  return cp.execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
}

function makeRepo() {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'git-rebased-integration-'));
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['config', 'user.email', 'test@example.com']);
  git(repo, ['config', 'user.name', 'Test User']);
  git(repo, ['config', 'commit.gpgsign', 'false']);
  fs.writeFileSync(path.join(repo, 'f.txt'), 'a\nold\nc\n');
  fs.writeFileSync(path.join(repo, 'g.txt'), 'hello world\nsep\n');
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-qm', 'base']);
  git(repo, ['checkout', '-qb', 'feature']);
  fs.writeFileSync(path.join(repo, 'f.txt'), 'a\nFEATURE\nc\n');
  fs.writeFileSync(path.join(repo, 'g.txt'), 'HELLO world\nsep\n');
  git(repo, ['commit', '-qam', 'feature changes']);
  git(repo, ['checkout', '-q', 'main']);
  fs.writeFileSync(path.join(repo, 'f.txt'), 'a\nMAIN\nc\n');
  fs.writeFileSync(path.join(repo, 'g.txt'), 'hello WORLD\nsep\n');
  git(repo, ['commit', '-qam', 'main changes']);
  cp.spawnSync('git', ['merge', 'feature'], { cwd: repo, encoding: 'utf8' });
  return fs.realpathSync(repo);
}

async function main() {
  const repo = makeRepo();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'git-rebased-userdata-'));
  console.log('[runTest] temp repo:', repo);
  let failed = false;
  try {
    await runTests({
      extensionDevelopmentPath: path.resolve(__dirname, '../..'),
      extensionTestsPath: path.resolve(__dirname, 'suite.cjs'),
      launchArgs: [
        repo,
        '--disable-extensions',
        '--disable-workspace-trust',
        `--user-data-dir=${userDataDir}`,
      ],
      extensionTestsEnv: {
        GIT_REBASED_TEST_REPO: repo,
      },
    });
  } catch (error) {
    failed = true;
    console.error(error);
  } finally {
    if (process.env.GIT_REBASED_KEEP_TEMP !== '1' && !failed) {
      fs.rmSync(repo, { recursive: true, force: true });
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } else {
      console.error('[runTest] kept temp dirs:', repo, userDataDir);
    }
  }
  if (failed) {
    process.exit(1);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

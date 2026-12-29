import { chromium } from 'playwright-core';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const CHROME_PATH =
  process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

export async function openHarness(pageName, options = {}) {
  const { width = 1412, height = 810, theme = 'dark', state = undefined } = options;
  const browser = await chromium.launch({ executablePath: CHROME_PATH, headless: true });
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', (error) => {
    errors.push(String(error));
    console.error('[pageerror]', error);
  });
  page.on('console', (message) => {
    if (message.type() === 'error') {
      errors.push(message.text());
      console.error('[console.error]', message.text());
    }
  });
  await page.addInitScript((initialState) => {
    window.__posted = [];
    window.__state = initialState;
    window.acquireVsCodeApi = () => ({
      postMessage(message) {
        window.__posted.push(message);
        window.dispatchEvent(new CustomEvent('harness-post', { detail: message }));
      },
      getState() {
        return window.__state;
      },
      setState(state) {
        window.__state = state;
      },
    });
    window.__send = (message) => window.postMessage(message, '*');
  }, state);
  await page.goto('file://' + path.join(rootDir, 'test/harness', `${pageName}.html`));
  await page.evaluate((t) => {
    document.body.className = t === 'light' ? 'vscode-light' : 'vscode-dark';
  }, theme);
  return { browser, page, errors, context };
}

export function conflictFixture(progress = false) {
  const make = (path, name, dir, total, resolvedCount, sideLeft = 'modified', sideRight = 'modified') => ({
    path,
    absolutePath: `/Users/idea/IdeaProjects/help-sources/intellij-platform/${path}`,
    name,
    directory: dir,
    leftStatus: sideLeft,
    rightStatus: sideRight,
    binary: false,
    totalConflicts: total,
    resolvedConflicts: progress ? resolvedCount : 0,
    hardConflicts: total,
    simpleConflicts: 0,
    hasProgress: progress,
    resolved: progress && resolvedCount === total,
    tracked: progress,
  });
  const unresolved = progress
    ? [
        make('src/main/snapshotting/add.md', 'add.md', 'src/main/snapshotting', 4, 0),
        make('src/main/snapshotting/mv.md', 'mv.md', 'src/main/snapshotting', 2, 1),
      ]
    : [
        make('src/main/snapshotting/add.md', 'add.md', 'src/main/snapshotting', 4, 0),
        make('src/main/snapshotting/mv.md', 'mv.md', 'src/main/snapshotting', 2, 0),
        make('src/main/snapshotting/notes.md', 'notes.md', 'src/main/snapshotting', 1, 0),
      ];
  const resolved = progress
    ? [make('src/main/snapshotting/notes.md', 'notes.md', 'src/main/snapshotting', 1, 1)]
    : [];
  return {
    operation: {
      kind: 'merge',
      summary: { type: 'merge', theirs: 'jb/updates', ours: 'jb/feature' },
      leftLabel: 'jb/feature',
      rightLabel: 'jb/updates',
      currentBranch: 'jb/feature',
      canAbort: true,
    },
    unresolved,
    resolved,
    canResolveAllSimple: false,
    canFinish: progress ? false : false,
  };
}

export function mergeFixture() {
  const baseLines = [
    'def configure(options):',
    '    settings = load_settings()',
    '    flags = []',
    '    verbose = False',
    '    timeout = 30',
    '',
    '    # Parse optional command line flags.',
    '    for key, value in options.items():',
    '        if key == "--dry-run":',
    '            flags.append(value)',
    '        elif key == "--force":',
    '            flags.append(value)',
    '        else:',
    '            continue',
    '',
    '    # Network related options.',
    '    retries = 3',
    '    backoff = 1.5',
    '    connection_pool = None',
    '    keep_alive = True',
    '    verify_tls = True',
    '    proxy = None',
    '    user_agent = "git-rebased/0.1"',
    '    max_redirects = 5',
    '    follow_redirects = True',
    '',
    '    # Caching layer.',
    '    cache_enabled = True',
    '    cache_dir = ".cache"',
    '    cache_ttl = 3600',
    '    cache_size = 128',
    '',
    '    # Logging.',
    '    log_level = "info"',
    '    log_format = "text"',
    '    log_file = None',
    '',
    '    # Build and return the final configuration object.',
    '    settings["flags"] = flags',
    '    settings["verbose"] = verbose',
    '    settings["timeout"] = timeout',
    '    settings["retries"] = retries',
    '    return settings',
  ];
  const leftLines = [...baseLines];
  // Left-only insertion after line 1 (index 1).
  leftLines.splice(1, 0, '    # Left branch: bootstrap defaults first.', '    defaults = bootstrap_defaults()');
  // Identical change of "verbose = False" -> both sides.
  const verboseIdx = leftLines.indexOf('    verbose = False');
  leftLines[verboseIdx] = '    verbose = True  # enabled by default';
  // Simple conflict on the "# Parse optional..." comment line.
  const parseIdx = leftLines.indexOf('    # Parse optional command line flags.');
  leftLines[parseIdx] = '    # Parse the optional command line flags.';
  // Hard conflict on the "--dry-run" line.
  const dryIdx = leftLines.indexOf('        if key == "--dry-run":');
  leftLines[dryIdx] = '        if key in ("--dry-run", "--simulate"):';
  // Left-only modification near bottom: cache_ttl.
  const ttlIdx = leftLines.indexOf('    cache_ttl = 3600');
  leftLines[ttlIdx] = '    cache_ttl = 7200  # left: keep entries for two hours';
  // Another hard conflict: return settings.
  const retIdx = leftLines.indexOf('    return settings');
  leftLines[retIdx] = '    return FinalSettings(settings)';

  const rightLines = [...baseLines];
  // Identical change: verbose.
  const rVerboseIdx = rightLines.indexOf('    verbose = False');
  rightLines[rVerboseIdx] = '    verbose = True  # enabled by default';
  // Simple conflict: same parse line, other part.
  const rParseIdx = rightLines.indexOf('    # Parse optional command line flags.');
  rightLines[rParseIdx] = '    # Parse optional command line flags carefully.';
  // Hard conflict: --dry-run.
  const rDryIdx = rightLines.indexOf('        if key == "--dry-run":');
  rightLines[rDryIdx] = '        if key == "--dry-run" or key == "--check":';
  // Right-only insertion: 3 lines after "--force" append.
  const forceIdx = rightLines.indexOf('            flags.append(value)', rightLines.indexOf('        elif key == "--force":'));
  rightLines.splice(forceIdx + 1, 0, '            seen_force = True', '            # Right branch: force implies verbose.', '            verbose = True');
  // Right-only modification: cache_size.
  const sizeIdx = rightLines.indexOf('    cache_size = 128');
  rightLines[sizeIdx] = '    cache_size = 256  # right: larger cache';
  // Another hard conflict: return settings.
  const rRetIdx = rightLines.indexOf('    return settings');
  rightLines[rRetIdx] = '    return dict(settings)';

  return {
    locale: 'en',
    repoRoot: '/Users/idea/IdeaProjects/demo',
    path: 'demo/configure.py',
    absolutePath: '/Users/idea/IdeaProjects/demo/demo/configure.py',
    operation: {
      kind: 'merge',
      summary: { type: 'merge', theirs: 'jb/updates', ours: 'jb/feature' },
      leftLabel: 'jb/feature',
      rightLabel: 'jb/updates',
      currentBranch: 'jb/feature',
      canAbort: true,
    },
    binary: false,
    leftText: leftLines.join('\n'),
    rightText: rightLines.join('\n'),
    baseText: baseLines.join('\n'),
    leftInfo: {
      label: 'jb/feature',
      ref: 'HEAD',
      commit: '4c1f2ab',
      author: 'Allen Zhang',
      date: '2026-12-14T10:21:00+08:00',
      subject: 'feature: bootstrap defaults and verbose mode',
    },
    rightInfo: {
      label: 'jb/updates',
      ref: '8f3c9d1e2b7a6c5d4e3f2a1b0c9d8e7f6a5b4c3d',
      commit: '8f3c9d1',
      author: 'Jane Doe',
      date: '2026-12-15T16:42:00+08:00',
      subject: 'updates: document optional flags and tune cache',
    },
    leftStatus: 'modified',
    rightStatus: 'modified',
    totalConflicts: 4,
    totalChanges: 9,
    options: {
      autoApplyNonConflicting: false,
      collapseUnchangedFragments: true,
      synchronizeScrolling: true,
      tabSize: 4,
    },
    ...(mergeFixture.savedState ? { savedState: mergeFixture.savedState } : {}),
  };
}


export function remotesFixture() {
  return {
    repos: [
      {
        root: '/Users/idea/IdeaProjects/help-sources/intellij-platform',
        name: 'intellij-platform',
        remotes: [
          { name: 'upstream', url: 'git@github.com:JetBrains/intellij-community.git' },
          { name: 'origin', url: 'https://github.com/example/intellij-platform.git' },
          {
            name: 'mirror',
            url: 'https://git.jetbrains.org/idea/intellij.git',
            pushUrl: 'ssh://git@git.jetbrains.org/idea/intellij.git',
          },
        ],
      },
    ],
  };
}

export function remotesNoOriginFixture() {
  return {
    repos: [
      {
        root: '/Users/idea/IdeaProjects/demo',
        name: 'demo',
        remotes: [],
      },
    ],
  };
}

export function remotesMultiRepoFixture() {
  return {
    repos: [
      {
        root: '/Users/idea/IdeaProjects/help-sources/intellij-platform',
        name: 'intellij-platform',
        remotes: [
          { name: 'origin', url: 'https://github.com/example/intellij-platform.git' },
          { name: 'upstream', url: 'git@github.com:JetBrains/intellij-community.git' },
        ],
      },
      {
        root: '/Users/idea/IdeaProjects/git-doc',
        name: 'git-doc',
        remotes: [
          { name: 'origin', url: 'https://github.com/JetBrains/GitDoc.git' },
        ],
      },
      {
        root: '/Users/idea/IdeaProjects/scratch',
        name: 'scratch',
        remotes: [],
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// Git sidebar view
// ---------------------------------------------------------------------------

export function gitViewFile(path, status, extra = {}) {
  const index = path.lastIndexOf('/');
  return {
    path,
    absolutePath: `/Users/idea/IdeaProjects/demo/${path}`,
    name: index >= 0 ? path.slice(index + 1) : path,
    directory: index >= 0 ? path.slice(0, index) : '',
    status,
    staged: false,
    hasUnstaged: status === 'modified' || status === 'deleted',
    ...extra,
  };
}

export function gitViewFixture() {
  return {
    repos: [
      { root: '/Users/idea/IdeaProjects/demo', name: 'demo' },
      { root: '/Users/idea/IdeaProjects/intellij-platform', name: 'intellij-platform' },
    ],
    activeRepoRoot: '/Users/idea/IdeaProjects/demo',
    pullStrategy: 'merge',
    active: {
      root: '/Users/idea/IdeaProjects/demo',
      name: 'demo',
      branch: 'feature/git-sidebar',
      detached: false,
      hasHead: true,
      upstream: 'origin/feature/git-sidebar',
      ahead: 2,
      behind: 1,
      operation: {
        kind: 'none',
        summary: { type: 'none' },
        leftLabel: '',
        rightLabel: '',
        currentBranch: '',
        canAbort: false,
      },
      files: [
        gitViewFile('src/app.ts', 'modified', { staged: true }),
        gitViewFile('src/utils/format.ts', 'modified'),
        gitViewFile('test/app.test.ts', 'added'),
        gitViewFile('legacy/old-config.ts', 'deleted'),
        gitViewFile('src/ui/new-name.ts', 'renamed', { origPath: 'src/ui/old-name.ts' }),
        gitViewFile('notes/todo.md', 'untracked'),
        gitViewFile('scratch.txt', 'untracked'),
      ],
      conflictCount: 0,
      hasRemotes: true,
      lastCommit: {
        shortHash: 'a1b2c3d',
        subject: 'feature: add sidebar quick actions',
        message: 'feature: add sidebar quick actions\n\nAdd fetch, pull and push buttons.',
      },
      recentMessages: [
        'feature: add sidebar quick actions\n\nAdd fetch, pull and push buttons.',
        'fix: keep draft state per repository',
        'refactor: extract worktree status parser',
      ],
    },
  };
}

export function gitViewConflictFixture() {
  const state = gitViewFixture();
  const a = state.active;
  a.branch = 'feature/merge-work';
  a.upstream = 'origin/feature/merge-work';
  a.ahead = 1;
  a.behind = 0;
  a.files = [
    gitViewFile('src/core/parser.ts', 'conflicted'),
    gitViewFile('docs/guide.md', 'conflicted'),
    gitViewFile('src/app.ts', 'modified'),
    gitViewFile('notes/todo.md', 'untracked'),
  ];
  a.conflictCount = 2;
  a.operation = {
    kind: 'merge',
    summary: { type: 'merge', theirs: 'jb/updates', ours: 'feature/merge-work' },
    leftLabel: 'feature/merge-work',
    rightLabel: 'jb/updates',
    currentBranch: 'feature/merge-work',
    canAbort: true,
  };
  return state;
}

export function gitViewOperationFixture() {
  const state = gitViewFixture();
  const a = state.active;
  a.branch = 'feature/rebase-work';
  a.upstream = 'origin/feature/rebase-work';
  a.ahead = 0;
  a.behind = 0;
  a.files = [gitViewFile('src/app.ts', 'modified')];
  a.conflictCount = 0;
  a.operation = {
    kind: 'rebase',
    summary: { type: 'rebase', branch: 'feature/rebase-work', onto: 'origin/main' },
    leftLabel: 'origin/main',
    rightLabel: 'feature/rebase-work',
    currentBranch: 'feature/rebase-work',
    canAbort: true,
  };
  return state;
}

export function gitViewCleanFixture() {
  const state = gitViewFixture();
  const a = state.active;
  a.files = [];
  a.ahead = 0;
  a.behind = 0;
  return state;
}

export function gitViewNoRemoteFixture() {
  const state = gitViewFixture();
  const a = state.active;
  delete a.upstream;
  a.hasRemotes = false;
  a.ahead = 0;
  a.behind = 0;
  return state;
}

export function gitViewNoRepoFixture() {
  return {
    repos: [],
    activeRepoRoot: undefined,
    active: undefined,
    pullStrategy: 'merge',
  };
}

export function historyFixture() {
  const merge = '1'.repeat(40);
  const p1 = '2'.repeat(40);
  const p2 = '3'.repeat(40);
  const root = '4'.repeat(40);
  return {
    repos: [
      { root: '/Users/idea/IdeaProjects/demo', name: 'demo' },
      { root: '/Users/idea/IdeaProjects/intellij-platform', name: 'intellij-platform' },
    ],
    activeRepoRoot: '/Users/idea/IdeaProjects/demo',
    active: {
      root: '/Users/idea/IdeaProjects/demo',
      name: 'demo',
      branch: 'feature/git-sidebar',
      detached: false,
      hasHead: true,
      hasMore: true,
      commits: [
        {
          hash: merge,
          shortHash: '1111111',
          parents: [p1, p2],
          author: 'Allen Yang',
          coAuthors: ['Claude Code'],
          date: '2026-12-18T10:00:00+08:00',
          subject: 'Merge branch feature/merge-work into main',
          refs: ['HEAD -> main', 'origin/main'],
        },
        {
          hash: p1,
          shortHash: '2222222',
          parents: [root],
          author: 'Jane Doe',
          coAuthors: ['Claude Code', 'Grace Hopper'],
          date: '2026-12-17T09:00:00+08:00',
          subject: 'feat: add conflict resolver',
          refs: [],
        },
        {
          hash: p2,
          shortHash: '3333333',
          parents: [root],
          author: 'Bob',
          date: '2026-12-16T08:00:00+08:00',
          subject: 'fix: tune merge engine',
          refs: ['tag: v1.0'],
        },
        {
          hash: root,
          shortHash: '4444444',
          parents: [],
          author: 'Allen Yang',
          date: '2026-12-15T07:00:00+08:00',
          subject: 'chore: base commit',
          refs: [],
        },
      ],
    },
  };
}

export function historyMergeFilesFixture() {
  return [
    { path: 'src/app.ts', name: 'app.ts', directory: 'src', status: 'modified' },
    { path: 'docs/guide.md', name: 'guide.md', directory: 'docs', status: 'added' },
  ];
}

export function historyEmptyFixture() {
  return {
    repos: [{ root: '/Users/idea/IdeaProjects/demo', name: 'demo' }],
    activeRepoRoot: '/Users/idea/IdeaProjects/demo',
    active: {
      root: '/Users/idea/IdeaProjects/demo',
      name: 'demo',
      branch: 'main',
      detached: false,
      hasHead: false,
      hasMore: false,
      commits: [],
    },
  };
}

export function historyNoRepoFixture() {
  return {
    repos: [],
    activeRepoRoot: undefined,
    active: undefined,
  };
}

export function historyReviewFixture() {
  return {
    locale: 'en',
    repoRoot: '/Users/idea/IdeaProjects/demo',
    path: 'src/app.ts',
    absolutePath: '/Users/idea/IdeaProjects/demo/src/app.ts',
    mode: 'review',
    review: {
      commit: '1'.repeat(40),
      shortHash: '1111111',
      subject: 'Merge branch feature/merge-work into main',
      parents: ['2'.repeat(40), '3'.repeat(40)],
    },
    operation: {
      kind: 'merge',
      summary: { type: 'merge', ours: '2222222', theirs: '3333333' },
      leftLabel: '2222222',
      rightLabel: '3333333',
      currentBranch: '',
      canAbort: false,
    },
    binary: false,
    leftText: 'const value = "main";\nexport function run() {\n  return value;\n}',
    rightText: 'const value = "feature";\nexport function run() {\n  return value;\n}',
    baseText: 'const value = "resolved";\nexport function run() {\n  return value;\n}',
    leftInfo: {
      label: '2222222',
      ref: '2'.repeat(40),
      commit: '2222222',
      author: 'Jane Doe',
      date: '2026-12-17T09:00:00+08:00',
      subject: 'feat: add conflict resolver',
    },
    rightInfo: {
      label: '3333333',
      ref: '3'.repeat(40),
      commit: '3333333',
      author: 'Bob',
      date: '2026-12-16T08:00:00+08:00',
      subject: 'fix: tune merge engine',
    },
    leftStatus: 'modified',
    rightStatus: 'modified',
    totalConflicts: 0,
    totalChanges: 0,
    options: {
      autoApplyNonConflicting: false,
      collapseUnchangedFragments: true,
      synchronizeScrolling: true,
      tabSize: 2,
    },
  };
}

export function historyChangedFilesFixture() {
  return [
    { path: 'src/app.ts', name: 'app.ts', directory: 'src', status: 'modified' },
    {
      path: 'docs/new.md',
      name: 'new.md',
      directory: 'docs',
      status: 'renamed',
      oldPath: 'docs/old.md',
    },
    { path: 'legacy/old.ts', name: 'old.ts', directory: 'legacy', status: 'deleted' },
  ];
}

export function branchesFixture() {
  return {
    repos: [
      { root: '/Users/idea/IdeaProjects/demo', name: 'demo' },
      { root: '/Users/idea/IdeaProjects/intellij-platform', name: 'intellij-platform' },
    ],
    activeRepoRoot: '/Users/idea/IdeaProjects/demo',
    active: {
      root: '/Users/idea/IdeaProjects/demo',
      name: 'demo',
      detached: false,
      currentBranch: 'feature/git-sidebar',
      operationKind: 'none',
      canAbort: false,
      local: [
        {
          name: 'feature/git-sidebar',
          current: true,
          upstream: 'origin/feature/git-sidebar',
          ahead: 2,
          behind: 0,
          gone: false,
          shortHash: '1111111',
          subject: 'feat: add sidebar quick actions',
          date: '2026-12-18T10:00:00+08:00',
        },
        {
          name: 'main',
          current: false,
          upstream: 'origin/main',
          ahead: 0,
          behind: 1,
          gone: false,
          shortHash: '2222222',
          subject: 'chore: release',
          date: '2026-12-17T09:00:00+08:00',
        },
        {
          name: 'legacy/old-branch',
          current: false,
          ahead: 0,
          behind: 0,
          gone: false,
          shortHash: '3333333',
          subject: 'old work',
          date: '2026-12-10T08:00:00+08:00',
        },
        {
          name: 'gone-branch',
          current: false,
          upstream: 'origin/gone-branch',
          ahead: 0,
          behind: 0,
          gone: true,
          shortHash: '4444444',
          subject: 'tracking gone',
          date: '2026-12-09T08:00:00+08:00',
        },
      ],
      remote: [
        {
          remote: 'origin',
          branch: 'feature/git-sidebar',
          displayName: 'origin/feature/git-sidebar',
          ref: 'refs/remotes/origin/feature/git-sidebar',
          currentUpstream: true,
          localExists: true,
          shortHash: '1111111',
          subject: 'feat: add sidebar quick actions',
          date: '2026-12-18T10:00:00+08:00',
        },
        {
          remote: 'origin',
          branch: 'main',
          displayName: 'origin/main',
          ref: 'refs/remotes/origin/main',
          currentUpstream: false,
          localExists: true,
          shortHash: '2222222',
          subject: 'chore: release',
          date: '2026-12-17T09:00:00+08:00',
        },
        {
          remote: 'origin',
          branch: 'remote-only',
          displayName: 'origin/remote-only',
          ref: 'refs/remotes/origin/remote-only',
          currentUpstream: false,
          localExists: false,
          shortHash: '5555555',
          subject: 'remote feature',
          date: '2026-12-16T09:00:00+08:00',
        },
        {
          remote: 'upstream',
          branch: 'develop',
          displayName: 'upstream/develop',
          ref: 'refs/remotes/upstream/develop',
          currentUpstream: false,
          localExists: false,
          shortHash: '6666666',
          subject: 'upstream dev',
          date: '2026-12-15T09:00:00+08:00',
        },
      ],
    },
  };
}

export function branchesDetachedFixture() {
  const state = branchesFixture();
  state.active.detached = true;
  state.active.currentBranch = '';
  state.active.currentCommitShort = 'abcdef1';
  for (const branch of state.active.local) {
    branch.current = false;
  }
  state.active.remote = state.active.remote.map((branch) => ({
    ...branch,
    currentUpstream: false,
  }));
  return state;
}

export function branchesNoRepoFixture() {
  return {
    repos: [],
    activeRepoRoot: undefined,
    active: undefined,
  };
}

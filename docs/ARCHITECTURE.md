# Architecture

[English](ARCHITECTURE.md) | [简体中文](ARCHITECTURE.zh-CN.md)

Git Rebased is split into four layers with a strict dependency direction:

```
src/shared  ◄──────────────┐
   ▲                       │
src/core (pure TS)         │
   ▲                       │
src/host (VS Code API) ────┘   src/webview (browser bundle)
                                  │
                         imports src/core + src/shared
```

- `src/core` and `src/shared` have **no** VS Code or DOM imports (except `src/shared/protocol.ts` importing types from core). They can run in Node, in Vitest, and in the browser bundle.
- `src/host` is Node/VS Code-only and is bundled to `dist/extension.js` (`platform: node`, `format: cjs`, `vscode` external).
- `src/webview` is browser-only, bundled by esbuild to `dist/webview/conflicts.{js,css}`, `dist/webview/merge.{js,css}`, `dist/webview/remotes.{js,css}`, `dist/webview/gitview.{js,css}`, `dist/webview/history.{js,css}` and `dist/webview/branches.{js,css}`. The conflict and merge bundles contain their own copy of the pure merge engine so editing and conflict actions are instant and offline; the remotes, history and branches bundles only need shared rules/protocol code, and the gitview bundle also includes the pure change-tree helper.

## 1. Merge engine (`src/core/mergeEngine.ts`, `src/core/diff.ts`)

The engine computes aligned three-way blocks from `base`, `left` (Yours) and `right` (Theirs) line arrays.

### 1.1 Line and character diffs

- `computeLineChanges(base, side)` uses jsdiff's Myers `diffArrays` and groups adjacent removed/added parts into `{ baseStart, baseEnd, sideStart, sideEnd }` replacement changes. Empty base ranges are insertions; empty side ranges are deletions. `diff.ts` also provides `computeTextChanges` for character-level changes on a single line.

### 1.2 Grouping into blocks

Changes from both sides are combined with union-find. Two changes are grouped when their base ranges "interact":

- non-empty vs non-empty: `a.start < b.end && b.start < a.end` (overlap);
- insertion `p` vs non-empty `[s, e)`: grouped only when strictly inside (`s < p < e`);
- insertion vs insertion at the same base position: grouped.

Insertions at the boundary of another side's replacement stay separate blocks, which lets them merge cleanly. A broad change on one side can group several changes from the other side (e.g. right replaces a 3-line span while left edits two lines inside it); the block's side content is extracted with a slice formula that includes the side's changes in the span plus unchanged base lines between them.

Blocks are sorted by `(baseStart, baseEnd)`, so insertion blocks at position `p` precede replacement blocks starting at `p`. Each block stores `baseLines`, `leftLines` and `rightLines` (what each side shows for that base span; the unchanged base lines when that side did not touch the span).

### 1.3 Block classification

- only left changed → `left`
- only right changed → `right`
- both changed, identical result → `identical`
- both changed, different → try `mergeSimpleLines`:
  - both replacements have the same number of lines as the base span (line-preserving, non-empty);
  - for each line, `mergeLineChars` computes character changes of each side with `diffChars`, deduplicates identical changes, and checks pairwise interactions. Compatible changes (including insertions at the boundary of another change) are applied together; overlapping distinct changes return `null`;
  - if every line merges → `simple` with `mergedLines`;
  - otherwise → `conflict`.

### 1.4 Decisions and result computation

Each block carries `leftChoice` / `rightChoice` (`pending | accepted | ignored`), `simpleMerged`, and `manual`. `getBlockResultLines(block)` is the single source of truth for structured results:

- `left` / `right`: accepted side's lines when accepted, otherwise base lines;
- `identical`: applied once when both sides are accepted, otherwise base;
- `simple`: `mergedLines` when `simpleMerged`, otherwise accepted side, otherwise base;
- `conflict`: accepted side when accepted, otherwise base.

Actions:

- `acceptSide(block, side)`: accepts that side; for conflicts it also marks the other side ignored (resolving the conflict).
- `ignoreSide(block, side)`: ignores that side. On a merged simple conflict, ignoring one side keeps the other accepted. Ignoring both sides of a conflict resolves it by keeping the base lines.
- `ignoreBlock`: ignores both sides.
- `resolveSimple`: marks a simple block as character-merged.
- `resetBlock`: returns to pending.
- `applyNonConflicting(scope)`: accepts left-only / right-only / identical blocks for `left`, `right` or `all`; conflicts and simple conflicts are never touched (matching JetBrains' behavior).
- `acceptAllConflicts(side)`: resolves every conflict block to one side.

`isBlockResolved` is true when a conflict/simple block has a manual edit, is merged, has an accepted side, or has both sides ignored. `summarizeBlocks` reports `changes` (each side-change counts once; identical counts once), total/remaining conflicts, simple conflict counts.

`autoMergeFile` is used by *Resolve All Simple Conflicts*: it returns a full merged result only when every block is non-conflicting or simple (no hard conflicts, no binary), applying all non-conflicting changes and merging all simple conflicts.

## 2. Editable document (`src/core/mergeDocument.ts`)

The merge window does not re-render from blocks after manual edits. Instead it maintains a list of **units**:

- `equal`: one unchanged base line (left/right = the line, result starts as the line);
- `block`: one merge block (left/right lines from the block, result starts from the block decision);
- `manual`: result-only lines inserted in unchanged regions (left/right empty).

Display rows are derived per unit: `rowCount = max(leftLines.length, resultLines.length, rightLines.length)`, top-aligned; shorter panes produce gap cells. Line numbers for all three panes are computed across the whole unit list, so gaps and collapsed spans never desynchronise numbering.

### Editing model

- **Manual edits are line-based**: typing updates the line's unit; `Enter`, `Tab`, `Backspace`, `Delete`, selection replacement, paste and cut all go through `replaceRange(start, end, text)` with positions `{ unitIndex, lineIndex, col }`.
- A single-line edit stays inside the unit; a multi-line replacement merges the affected lines into the start unit, empties intermediate units' result lines, keeps the end line's suffix, and removes empty `manual` units.
- Touching a block unit sets `block.manual = true`, which resolves a conflict manually and makes its gutter controls inactive. Choosing accept/ignore/apply later clears `manual` and re-syncs the unit from the structured result.
- `setLineText` is used for native contenteditable typing/IME; structural keys are handled in the webview via `replaceRange` so cross-cell selections remain consistent.
- `serialize()` stores block choices plus every unit's kind/lines, and `restore()` validates that the saved structure still matches a freshly built block model (same block count, base lines, same equal base indexes). Invalid or stale state is rejected safely.

### Collapse & persistence

- `getVisibleEntries(collapse, expandedRuns, context=2)` collapses runs of unchanged `equal` units longer than `2 * context + 1` into `{ hiddenCount, runKey }` placeholder entries; `getHiddenUnitIds` hides their unit ids while `buildRows(hidden)` still advances line numbers.
- Serialized state is also used for **Save and Close** partial sessions (stored in `workspaceState`).

## 3. Git layer (`src/core/git.ts`, `src/core/text.ts`)

- `runGitBuffer` spawns `git` without a shell, with `LC_ALL=C`, `GIT_TERMINAL_PROMPT=0`, `GIT_OPTIONAL_LOCKS=0` (so read-only queries such as `git status` never take the index lock and race with write commands), optional stdin for `update-index --index-info`, and collects stdout as a Buffer (blobs can be binary/large).
- `inspectRepo(root)` runs `git status --porcelain=v2 -z --branch --untracked-files=no` and `git ls-files -u -z`, then inspects the absolute git dir:
  - `rebase-merge/` or `rebase-apply/` (with `applying` → `am`, otherwise `rebase`),
  - `MERGE_HEAD`, `CHERRY_PICK_HEAD`, `REVERT_HEAD`,
  - fallback `generic` when unmerged entries exist without an operation marker.
  - Branch labels come from `MERGE_MSG` (`extractMergeSource`), `rebase-merge/{head-name,onto,stopped-sha}`, `REBASE_HEAD`, commit hashes, or `git name-rev`. The signature combines operation kind, relevant hashes and the index mtime so external operations are detected.
- **Stage mapping**: `mapStagesForKind` returns `{base: stage 1, left: stage 2, right: stage 3}`, except during rebase where `left = stage 3` (the replayed local commit) and `right = stage 2` (upstream). Missing stages represent deleted sides.
- `loadMergeInputs` reads blobs with `git cat-file blob`, detects binary via NUL bytes, decodes text with `decodeText` (UTF-8, BOM, CRLF detection, normalized LF lines) and remembers formatting metadata; missing sides become empty line arrays.
- **Writes**:
  - text results: `serializeText(lines, meta)` (empty line array writes an empty file), write the working file, `git add -- path`;
  - deletion resolutions: remove the file and `git rm -f --ignore-unmatch`;
  - binary/whole-side: write the exact blob buffer and `git add`, or delete if the side is missing;
  - `Save and Close`: write the working file only (no staging).
- **Revert**: `git rm --cached -q -f --ignore-unmatch`, feed the original stage lines to `git update-index --index-info`, then `git checkout --conflict=merge -- path` to recreate conflict markers.
- **Completion**: `continueOperation` runs `git commit --no-edit` for merges and `git -c core.editor=true <op> --continue` with `GIT_EDITOR=true` / `GIT_SEQUENCE_EDITOR=true` for rebase/cherry-pick/revert/am. `abortOperation` runs the matching `--abort`.
- **Metadata**: `getRevisionInfo` reads commit metadata with `git log -1 --format=...`; `getBlameInfo` parses `git blame -L n,n --porcelain <ref>`.

### 3.1 Remote plumbing

- `readRemotes(root)` in `git.ts` parses `git config --null --get-regexp '^remote\.'` (the first `remote.<name>.url` is the fetch URL, an optional `pushurl` is kept separately), filters entries without a URL and sorts with `compareRemoteNames` (`origin` first, then code-point order). The result is part of `RepoInspection.remotes` and therefore of every snapshot.
- `src/core/remotes.ts` wraps remote mutations and network checks as real Git commands with `--` option terminators: `git remote add -- <name> <url>`, `git remote rename -- <old> <new>`, `git remote set-url -- <name> <url>`, `git remote remove -- <name>`, `git fetch -- <name>` (120 s timeout) and `git ls-remote -- <url>` (20 s timeout, returned as `{ ok, error? }`). `runGitBuffer` accepts an optional `timeoutMs` that kills the child process and surfaces a `GitError` (or a failed result when `allowFailure` is set).
- `isValidRemoteName` lives in `src/shared/remoteRules.ts` so both the host and the browser bundle validate names with the same Git ref-name rules (no empty/option-like names, no whitespace or control characters, no `..`, `@{`, `~^:?*[\`, no empty/leading-dot/locked path components).

### 3.2 Worktree status and operations (`src/core/worktree.ts`, `src/core/operations.ts`)

- `readWorktreeStatus(root)` runs `git status --porcelain=v2 -z --branch --untracked-files=all` and `git log -1 --format=...` to produce `{ branch, detached, hasHead, upstream?, ahead, behind, files, lastCommit? }`. `parsePorcelainV2Status` is a pure parser handling branch headers (`# branch.oid`, `branch.head`, `branch.upstream`, `branch.ab`), ordinary changes (`1 `), renames/copies with their NUL-separated original path (`2 `), unmerged entries (`u ` → `conflicted`) and untracked files (`? ` → `untracked`). Each file carries `{ path, origPath?, status, staged, hasUnstaged }`; the list is sorted by path.
- `commitChanges(root, { message, amend, paths, forceAll })` trims and validates the message, re-reads fresh worktree status, refuses unresolved conflicts and empty selections (unless amending), unstages previously staged files that are not selected (falling back to `git rm --cached` before the first commit), stages each selected path with `git add -A -- <path>` (only the new path for renames), and runs `git commit [--amend] -m <message>`. It returns `{ hash, shortHash, subject, message }` and throws `OperationError` with stable codes (`EMPTY_MESSAGE`, `NO_CHANGES`, `UNRESOLVED_CONFLICTS`, `DETACHED_HEAD`, `NO_REMOTE`).
- `pushChanges(root)` requires a branch (rejects detached HEAD), uses `git push` when an upstream is configured, and otherwise picks `origin` (or the first remote) and runs `git push --set-upstream -- <remote> <branch>`; it returns `{ pushed, branch, remote?, setUpstream }`. `pullChanges(root, strategy)` maps `merge` / `rebase` / `ff-only` to `git pull --no-rebase` / `--rebase` / `--ff-only`. `fetchAllRemotes(root)` requires at least one remote and runs `git fetch --all` with a timeout. `rollbackPaths(root, paths)` deletes untracked files, removes newly added staged files (`git rm -f` plus file removal), restores tracked files with `git restore --source=HEAD --staged --worktree -- <path>` (for staged renames: removes the new path and restores the original), and refuses conflicted paths.

### 3.3 Branch management (`src/core/branches.ts`)

- `readBranches(root)` runs `git for-each-ref` for `refs/heads` and `refs/remotes` with NUL-separated formats, plus `readRemotes` and `git symbolic-ref --short -q HEAD`. Pure parsers `parseLocalBranchRefs` (current flag from `%(HEAD)`, upstream, `ahead`/`behind`/`gone` from `%(upstream:track,nobracket)`, subject, date) and `parseRemoteBranchRefs` (skips symbolic refs such as `origin/HEAD`, derives `remote`/`branch` using configured remote names, computes `currentUpstream` and `localExists`, sorts `origin` first then alphabetically) make the parsing testable. Local branches sort with the current branch first.
- `checkoutBranch(root, target, strategy)` resolves the target (`refs/heads/<name>` for local; `refs/remotes/<remote>/<branch>` for remote, creating a tracking branch when no local branch with the branch name exists or switching to the existing local branch). It reads `HEAD` and refuses branch switching when `inspectRepo` reports an active operation or unresolved conflicts (`BLOCKED` with the operation kind). `direct` runs `git switch` (or `git switch --create <local> --track <remote>/<branch>`); overwrite errors are parsed by `parseCheckoutConflictPaths` into a `BranchCheckoutError` with `CONFLICT` and the affected paths. `smart` stashes with `git stash push --include-untracked`, switches, then restores with `git stash pop --index` and falls back to plain `git stash pop` when only the index conflicts; conflicts produced by restoring are returned as `stashConflictPaths`. `force` runs `git reset --hard HEAD` and `git clean -fd` before switching. Other failures map to `NOT_FOUND` or `FAILED`.
- `AppController.branchCheckout` maps these outcomes to the webview: `ok` (with localized message; stash conflicts also refresh and open the Conflicts dialog), `conflict` with paths, `blocked` with the operation kind, or `error`. Successful switches always trigger `manager.refresh('action')`, which updates all views.
- `mergeBranch(root, ref, branchLabel)` refuses detached HEAD (`DETACHED`), active operations or unresolved conflicts (`BLOCKED` with the operation kind), and missing refs (`NOT_FOUND`). It runs `git merge --no-edit <ref>`: on success it reports whether `HEAD` stayed the same (`alreadyUpToDate`); on failure it returns the unmerged index paths as `conflicts` so the caller can open the Conflicts dialog, or throws `FAILED` with Git's message (for example when local changes would be overwritten).
- `isValidBranchName(name)` mirrors Git's branch ref-format rules (no whitespace/control characters or `~^:?*[\`, no `..`, `//`, `@{`, leading `-`, leading/trailing `/`, trailing `.`, dotted or `.lock` path components, and not `HEAD` or `@`) for instant prompt validation. `createBranch(root, name)` re-checks the name with `git check-ref-format --branch`, refuses active operations or conflicts (`BLOCKED` with the operation kind) and existing local branches (`EXISTS`), then runs `git switch --create <name>` and returns `{ branch }`; failures throw `BranchCreateError` with codes `INVALID`, `EXISTS`, `BLOCKED` or `FAILED`.

## 4. Extension host (`src/host/`)

### 4.1 `RepoManager`

- Discovers repositories from workspace folders and the active/visible editors (`git rev-parse --show-toplevel`).
- Watches each repository's git dir (`fs.watch` on `index`, `HEAD`, `MERGE_HEAD`, `MERGE_MSG`, `CHERRY_PICK_HEAD`, `REVERT_HEAD`, `REBASE_HEAD`, `rebase-merge`, `rebase-apply`, etc.) with a 200 ms debounce. Refreshes are serialized through a promise chain.
- On each refresh it builds a `RepoSnapshot`:
  - prunes the tracker against current conflicts/operation,
  - analyses every unresolved conflict (loads inputs, builds blocks, computes total/hard/simple conflict counts, binary flag, sides' status, and partial-progress counts from saved choices),
  - adds resolved entries from the tracker,
  - computes `canResolveAllSimple` and `canFinish`,
  - includes `worktree: WorktreeStatus` built in parallel with `inspectRepo` via `readWorktreeStatus(root)`.
- Public actions (`resolveWholeFile`, `resolveAllSimple`, `applyTextResult`, `applyBinaryResult`, `savePartial`, `revertResolution`, `buildMergeInit`, `finish`, `abort`) always inspect fresh Git state before mutating, then update the tracker and refresh.

### 4.2 `TrackerStore`

Stores per-repository entries in `workspaceState`:

- repository operation kind,
- per file: original stages 1/2/3 (for revert), total/resolved conflict counts, `resolved`, resolution kind, optional saved `SavedMergeState` and partial counts.

Pruning rules:

- if a merge/rebase/cherry-pick/revert/am has ended, the repository tracker is dropped;
- generic resolutions (stash pop) stay listed until the user finishes/aborts;
- a resolved entry that becomes conflicted again is dropped;
- a partial entry that is no longer unmerged (staged externally) is promoted to resolved.

### 4.3 `AppController`

Coordinates UI and behavior:

- Owns the panels, tree provider, tree view, and status bar item.
- Listens to `RepoManager` changes and updates context keys (`gitRebased.hasConflicts`, `gitRebased.hasOperation`), tree, status bar, and open Conflicts dialogs.
- **Auto-open**: for a repository with unresolved conflicts it opens the Conflicts dialog when `gitRebased.autoOpenConflicts` is enabled, unless the user dismissed that exact conflict signature. Dismissing the dialog updates the dismissed signature when our own actions (`action`/`config`) change the state, so resolving from the tree or Merge window does not resurrect a dismissed dialog; external conflicts produce a new signature and open again. With auto-open disabled an information notification with a Resolve action is shown once per signature.
- **Merge window flow**: after **Apply Changes**, the panel closes and the controller opens the next unresolved file, or reopens the Conflicts dialog when none remain. After **Save and Close** it opens the Conflicts dialog to show remaining files/progress. **Accept and Finish** closes the dialog and merge windows on success, or keeps the dialog open with a warning if a continued rebase produced new conflicts.
- **Compare with Clipboard** writes the clipboard and current result lines to temp files and opens VS Code's built-in diff editor beside the merge window.
- Configuration changes update the runtime locale (`vscode.env.language` + `gitRebased.language`) and push a `locale` message to all webviews without reloading; panel titles, tree, Git sidebar and status bar are updated as well.
- Commands registered in `extension.ts` delegate to controller methods; tree item commands accept the `ConflictTreeNode` argument.

### 4.4 Panels

`ConflictsPanels` and `MergePanels` create webview panels with `retainContextWhenHidden`, a CSP-restricted HTML shell referencing the built assets via `asWebviewUri`, and a nonce. Each panel manager translates webview messages into controller/manager actions and localized notices. `MergePanels` also handles `blame` requests and returns `blameResult` messages.

### 4.5 Git sidebar (`GitViewProvider` and controller)

- `GitViewProvider` implements `WebviewViewProvider` for `gitRebased.gitView` (CSP HTML shell, `retainContextWhenHidden`). The view is contributed through `contributes.views.gitRebased`, so the full Commit tool window lives in the extension's own **Git Rebased** activity-bar container next to the conflicts and remotes views; the native quick action buttons are contributed separately to VS Code's built-in Source Control view and main UI. On `ready` it posts `init` with the locale and `buildGitViewState()`; snapshot changes push `update`, locale changes push `locale`, and `GitViewProvider.update()` is a no-op until the webview is ready. `focusComposer()` posts `{ type: 'focusComposer' }` (queued until the webview is ready and sent right after `init`) so native Commit actions land in the message box.
- **Git view title actions**: the Git view title bar keeps `gitRebased.refresh`, `gitRebased.remotes.manage` (Git Remotes dialog), `gitRebased.showConflicts` (Conflicts dialog) and `gitRebased.merge` (Merge Branch...). History and Branches remain available through the activity-bar views, the branch pill/settings menu and the command palette. `commandMergeBranch()` refreshes snapshots, rejects detached HEAD, active operations and unresolved conflicts (offering Resolve Conflicts), reads local/remote branches with `readBranches` and presents a quick pick of branches to merge into the current branch. `performMerge(root, ref, branchLabel)` calls `mergeBranch`, refreshes all views, opens the Conflicts dialog when the result contains conflict paths, or reports success/already-up-to-date; `BranchMergeError` maps `BLOCKED`, `DETACHED`, `NOT_FOUND` and `FAILED` to localized notifications.
- **Native quick actions**: `gitRebased.quick.fetch`, `quick.pull`, `quick.push` and `quick.commit` are registered in `extension.ts` and contributed to `scm/title` (`navigation@10`–`13`), `scm/repository` and `editor/title` (`navigation@10`–`13`), gated by `scmProvider == git` / `gitRebased.hasRepos` and the `gitRebased.showScmActions` / `showEditorActions` config context keys. `AppController.runQuickRemote()` resolves the target repository (explicit `root`/`rootUri`/`repository.rootUri` argument from SCM menus, resolved through `fs.realpath` if needed, otherwise `activeGitViewSnapshot()`), guards against concurrent quick actions with a `quickBusy` field that is mirrored to the `gitRebased.quickBusy` context key, calls `gitViewFetch` / `gitViewPull` / `gitViewPush`, and reports the outcome (`error` → error message, `warning` → warning message, `successMessage` → information message) through VS Code notifications. `commandQuickCommit()` pins and focuses the repository's view (`gitRebased.gitView.focus`, falling back to `workbench.view.extension.gitRebased`) and calls `gitViewProvider.focusComposer()`.
- **Status bar quick buttons**: four `StatusBarItem`s next to the branch widget (`$(repo-fetch)`, `$(repo-pull)`, `$(repo-push)`, `$(git-commit)`, right-aligned priorities 91–94, hidden when no repository exists or `gitRebased.showStatusBarActions` is `false`) invoke the same quick commands; while a quick remote action is running its icon shows `$(sync~spin)`. Both `showStatusBarActions` and `showStatusBarWidget` (which hides the branch widget and conflict indicator) default to `false`, so the extension does not occupy the status bar unless the user opts in.
- `AppController.buildGitViewState()` returns sorted repositories, the active repository (pinned via `selectGitViewRepo()` when the workspace has several) and `gitRebased.pullStrategy`. The active repository contains branch/tracking information, the current operation (`OperationInfo`), mapped `files` with `absolutePath`/`name`/`directory`/`status`/`staged`/`hasUnstaged`, `conflictCount`, `hasRemotes`, `lastCommit`, and recent commit messages (stored per repository in `workspaceState` under `gitRebased.recentMessages.v1`, most recent first, seeded from the last commit message).
- Request/response protocol: operations carry a client-generated `requestId` and receive an `operationResult` with `{ ok, canceled?, error?, warning?, successMessage?, clearDraft?, state }`. Fetch, pull, push, continue and commit (including commit + push) run through `controller.gitViewFetch`, `gitViewPull`, `gitViewPush`, `gitViewContinue` and `gitViewCommit`; the controller localizes `OperationError` codes and Git failures. A pull whose result leaves conflicts resolves with the localized `pullConflicts` error after refreshing, so the webview shows the next state (conflict banner/files) together with the toast. `gitViewCommit` passes the requested paths through unfiltered to `commitChanges` (which re-reads the worktree, so edits made since the last refresh are included) and records the message in the history on success. During an active operation (`forceAll`) all committable files are committed.
- Non-RPC messages: `refresh`, `selectRepo`, `rollback` (modal confirmation through `vscode.window.showWarningMessage`, then `rollbackPaths` and refresh), `abortOperation` (delegates to the existing confirmed abort flow), `continueOperation`, `showDiff` (writes `HEAD:<path>` and the working file to temp files and opens `vscode.diff` in preview mode), `openFile`, `resolveFile` (opens the Merge Revisions window), `resolveConflicts` (opens the Conflicts dialog) and `manageRemotes` (opens the Git Remotes dialog).
- A `**/*` file watcher debounces 400 ms into `manager.refresh('watch')` (ignoring `.git` paths), complementing the `.git`-directory watcher; active-editor changes and configuration changes also refresh the widget and provider. A right-aligned status-bar item (`gitRebased.openGitView`, priority 90) shows `$(git-branch) <branch>` with outgoing/incoming counts and is hidden when no repository exists; it is only shown when `gitRebased.showStatusBarWidget` is enabled (default `false`).

### 4.6 Case study: attaching quick actions to the built-in Git extension

The extension keeps its full Commit tool window in its own sidebar (`contributes.views.gitRebased`) and attaches the one-click Fetch / Pull / Push / Commit actions to VS Code's built-in Git UI (`vscode.git`) purely through contribution points and commands — no patch, no dependency on the built-in extension's API. This is the reference pattern for further "attach to an existing plugin" features.

**What the built-in Git extension contributes.** `vscode.git` registers the SCM provider with id `git` and populates `scm/title`: its `git.commit` and `git.refresh` commands are in the inline `navigation` group, while pull / push / fetch sit in the `1_header` overflow group. The active provider is exposed to every extension as the `scmProvider` context key (`scmProvider == git`).

**Our additions (minimal manifest shape).**

```json
{
  "commands": [
    {
      "command": "gitRebased.quick.pull",
      "title": "%command.quick.pull%",
      "category": "Git Rebased",
      "icon": "$(repo-pull)",
      "enablement": "gitRebased.hasRepos && !gitRebased.quickBusy"
    }
  ],
  "menus": {
    "scm/title": [
      {
        "command": "gitRebased.quick.pull",
        "when": "scmProvider == git && gitRebased.hasRepos && config.gitRebased.showScmActions",
        "group": "navigation@11"
      }
    ],
    "scm/repository": [
      {
        "command": "gitRebased.quick.pull",
        "when": "scmProvider == git && gitRebased.hasRepos",
        "group": "1_gitRebased@2"
      }
    ],
    "editor/title": [
      {
        "command": "gitRebased.quick.pull",
        "when": "gitRebased.hasRepos && config.gitRebased.showEditorActions",
        "group": "navigation@11"
      }
    ]
  }
}
```

Fetch, Push and Commit are contributed the same way with `navigation@10`, `@12`, `@13` and groups `1_gitRebased@1`, `@3`, `@4`. `navigation@N` renders inline title icons after the built-in items; other groups fall into the overflow `...` menu. The `when` clauses use the built-in `scmProvider` key plus context keys set by `AppController.updateContextKeys`: `gitRebased.hasRepos`, `gitRebased.quickBusy`, and the config-derived `config.gitRebased.showScmActions` / `showEditorActions`.

**Host side.**

- `extension.ts` registers the four commands, forwarding an optional argument (the built-in repository object from `scm/repository`).
- `AppController.runQuickRemote(kind, arg)` resolves the repository root from `arg` (`string`, `{ root }`, `{ rootUri: { fsPath } }` or `{ repository: { rootUri: { fsPath } } }`, `fs.realpath`-normalized with fallback to `activeGitViewSnapshot()`); rejects concurrent invocations via `quickBusy`; mirrors busy to the `gitRebased.quickBusy` context key; calls the same `gitViewFetch` / `gitViewPull` / `gitViewPush` used by the webview (including progress notifications and refresh); reports `error` / `warning` / `successMessage` as VS Code messages; clears busy in `finally`.
- `commandQuickCommit(arg)` resolves and pins the repository with `selectGitViewRepo`, focuses the view (`gitRebased.gitView.focus`, falling back to `workbench.view.extension.gitRebased`) and calls `GitViewProvider.focusComposer()`, which queues `{ type: 'focusComposer' }` until the webview is ready (sent right after `init`) or posts it immediately.
- Status bar buttons are four `StatusBarItem`s created in the constructor (right priorities 91–94, commands `gitRebased.quick.*`); `updateGitWidget()` shows / hides them according to the setting and switches the active kind's icon to `$(sync~spin)`.

**Adding another attached action (checklist).**

1. Implement or reuse a core operation and expose a controller method returning `GitOperationOutcome`.
2. Declare the command with an icon and `enablement: "gitRebased.hasRepos && !gitRebased.quickBusy"` in `package.json` plus NLS keys.
3. Add menu entries in `scm/title` (`navigation@N`), `scm/repository` (`1_gitRebased@N`) and optionally `editor/title` (`navigation@N`) with the same `when` expressions.
4. Register it in `extension.ts` and implement the handler in `AppController` (reuse the `runQuickRemote` guard and outcome notifications).
5. For a status bar button, create a `StatusBarItem` in the constructor, dispose it with the controller and update text / tooltip / visibility in `updateGitWidget()`.
6. Cover the manifest entries and the command round-trip in `test/integration/suite.cjs`.

### 4.7 Remotes panel, tree and controller

- `RepoManager.buildRemotesState()` returns sorted repositories and remotes (`origin` first) for both the dialog and the tree. Remote actions always mutate through `git` and then call `refresh('action')`: `addRemote(root, name, url, fetch)` runs `remote add` and optionally `fetch`; `editRemote` runs `rename` when the name changed, `set-url` when the URL changed (rolling back the rename if `set-url` fails), then optionally `fetch`; `removeRemote` and `fetchRemote` wrap the corresponding commands. A failed optional fetch does not undo the remote change: the action resolves with `{ warning }`, which the dialog reports via `remotes.toast.savedFetchFailed`. `checkRemoteUrl` runs the `ls-remote` probe without touching snapshots.
- `RemotesPanel` is a singleton webview panel (`retainContextWhenHidden`, CSP shell) hosting the **Git Remotes** dialog. Its message handlers translate `checkUrl`, `addRemote`, `updateRemote`, `removeRemote` and `fetchRemote` into controller calls and reply with `urlCheckResult` / `operationResult` (the latter includes the refreshed `RemotesState`). `open(startAction?)` stores a pending `startAction` until the webview sends `ready`, so commands such as *Add Remote...* or *Edit Remote...* can open the dialog with the Define Remote modal already visible. `update()` pushes fresh state when snapshots change; `updateLocale()` retitles the panel and forwards the locale.
- `RemotesTreeProvider` feeds the `gitRebased.remotesView` sidebar view: sorted repository nodes (expanded) → remote nodes (name, URL description, push URL in the tooltip) or an "empty" hint node that opens the add dialog. Inline actions call *Add Remote*, *Fetch Remote*, *Edit Remote* and *Remove Remote*; *Copy Remote URL* is offered in the context menu. Clicking a remote opens the edit dialog.
- `AppController` registers the remotes commands: `gitRebased.remotes.manage`, `gitRebased.remotes.add` (repo node/root argument for the tree, quick pick for palette when multiple repositories exist) and the hidden tree commands `remotes.tree.edit`, `remotes.tree.remove` (native VS Code modal confirmation), `remotes.tree.fetch` (progress notification) and `remotes.tree.copyUrl`. It also sets the `gitRebased.hasRepos` context key (for the Remotes welcome view) and refreshes the remotes panel/tree on every snapshot change and locale switch. The git-directory watcher includes `config`, `refs`, `packed-refs` and `FETCH_HEAD`, so remote changes made in a terminal propagate automatically.

### 4.8 Project switcher (`recentProjectsStore.ts`, `core/recentProjects.ts`, controller quick pick)

VS Code has no public API for adding a dropdown to the window title bar, so the project switcher is a native quick pick menu in the main window instead of a sidebar view. It is opened by the `gitRebased.projects.switch` command, contributed to `editor/title` (`navigation@9`, gated by `config.gitRebased.showProjectSwitcher`) and available in the command palette for custom keybindings. `gitRebased.projects.useTitleBar` sets `workbench.editor.editorActionsLocation` to `titleBar`, which moves editor title actions (including this button) into the window title bar; the top-left title bar area itself has no stable extension API.

- `src/core/recentProjects.ts` holds the pure list helpers: `normalizeRecentProjects` validates stored JSON (accepts `{ projects }` or an array), drops empty entries, de-duplicates by URI keeping the newest `lastOpened`, sorts newest first and caps the list at `RECENT_PROJECTS_LIMIT` (10); `addRecentProject` moves an entry to the front with a fresh timestamp; `removeRecentProject` drops one URI.
- `src/host/sharedStorage.ts` derives `<User>/.git-rebased` from `context.globalStorageUri` (stripping `/profiles/<id>` or `/globalStorage` segments) so all VS Code profiles of the installation share data; it falls back to the OS temp directory if the path has an unexpected layout. `RecentProjectsStore` (host) reads and writes `<User>/.git-rebased/recent-projects.json` atomically (temp file + rename), migrating an existing per-profile `globalStorage` file on first read. `currentWorkspaceProject()` maps the current window to a recent entry: a non-untitled `workspaceFile` becomes `kind: 'workspace'`, a single workspace folder becomes `kind: 'folder'`; empty windows and multi-root windows without a workspace file are skipped. `AppController.initialize()` and workspace-folder changes call `recordCurrentProject()`.
- `OpenWindowsRegistry` (`src/host/openWindows.ts`) keeps a per-window presence file under `<User>/.git-rebased/open-windows/<id>.json` (shared across profiles of the installation) (`id`, `pid`, workspace `name`/`uri`/`kind`, `startedAt`, `updatedAt`, `lastActiveAt`). Each window writes atomically on activation, workspace change and window focus, heartbeats every 5 s, removes its file on dispose, and `list()` filters stale entries (older than 20 s or dead PIDs) sorted by `lastActiveAt`. `focusOpenWindow()` for another window calls `vscode.openFolder(uri, { forceNewWindow: true })`; VS Code detects that the folder/workspace is already open and focuses that existing window instead of opening a duplicate. Windows without a workspace URI fall back to `workbench.action.switchWindow`.
- `AppController.listRecentProjects()` reads VS Code's internal `_workbench.getRecentlyOpened` command (guarded by try/catch, returning `{ workspaces, files }` with `$mid` URI components) to mirror the Welcome page's Recent workspaces, maps `folderUri` / `workspace.configPath` entries to `RecentProject` items, then appends any entries from `RecentProjectsStore` not already present. `commandProjectsSwitch()` filters out URIs of open windows and slices to `RECENT_PROJECTS_LIMIT` (10).
- `AppController.commandProjectsSwitch()` builds a `createQuickPick()` menu with only two sections: **Open Windows** at the top (all live windows, current one marked with `folder-active` and a "Current" description) and **Recent Projects** (at most 10 entries, excluding projects already listed as open; an empty-state hint appears only when both lists are empty). Recent rows carry two inline `QuickInputButton`s: open in the current window and remove from history. Pressing Enter opens the selected recent project in a new window or focuses the selected open window; `onDidTriggerItemButton` handles the inline buttons; `onDidHide` resolves cancellation.
- `openProject` touches `lastOpened` first so the entry moves to the top immediately, then calls `vscode.openFolder(uri, { forceNewWindow: true })` for a new window or `{ forceReuseWindow: true }` for the current window. Because VS Code exposes no API to enumerate windows, "Switch Window..." uses VS Code's own window picker rather than listing windows in the menu.

### 4.9 Git history view (`HistoryViewProvider`, `HistoryReviewPanels`, `core/history.ts`)

- `src/core/history.ts` reads the commit list with `git log -z --decorate=short --format=... --max-count=<limit+1>` (from HEAD, newest first) and parses NUL-delimited fields (`%H`, `%h`, `%P`, `%an`, `%aI`, `%D`, `%s`, `%B`) in the pure `parseGitLog`. `parseCoAuthors(message)` extracts display names from `Co-authored-by:` trailer lines (ignoring the subject line, stripping `<email>` and deduplicating, case-insensitively matching the trailer key), and `parseGitLog` exposes them as optional `coAuthors` after removing the primary author. `readHistoryLog(root, limit)` returns `{ commits, hasMore }`; unborn or unreadable repositories yield an empty list.
- Merge commit files come from `readMergeCommitFiles(root, hash)`: the union of the combined diff (`git diff-tree --cc -r --name-only --no-commit-id -z <merge>`) and files modified on both sides since `git merge-base <parent1> <parent2>`, so conflicts resolved entirely to one parent are included alongside manual merge edits. Statuses come from the merge-vs-first-parent diff (`--no-renames`); files identical to the first parent default to `modified`. Non-merge commits return an empty list.
- Regular commit files come from `readCommitChangedFiles(root, hash)`: `git diff-tree -r --name-status --no-commit-id -z --find-renames <parent> <hash>` (or `--root` for a root commit), parsing rename pairs into `oldPath`. `AppController.loadHistoryCommitFiles` dispatches merge commits to `readMergeCommitFiles` and all other commits to `readCommitChangedFiles`. `openHistoryCommitDiff` builds `git:` object URIs for the parent and commit sides (using an empty temp file when one side does not exist, e.g. added, deleted or root files) and opens the system two-pane diff with `vscode.diff`.
- `loadMergeReviewInputs(root, commit, path)` loads the file from the first parent, second parent and merge commit (`ls-tree -z` + `cat-file blob`), decodes UTF-8 lines and detects NUL-byte binaries. `RepoManager.buildHistoryMergeReviewInit` packs this into a `MergeInitState` with `mode: 'review'` and `review: { commit, shortHash, subject, parents }`; `baseText` holds the historical merge result, `leftText` the first parent and `rightText` the second parent.
- `HistoryViewProvider` is a webview view (`gitRebased.historyView`) in the Git Rebased container. It posts `init`/`update`/`locale`/`scrollToTop`, handles `refresh`, `selectRepo` (shared pinned repository with the Git view), `loadMore` (page size 50, capped at 1000), lazy `loadCommitFiles` (results cached per commit in the webview), `copyText` (writes a hash or commit message with `vscode.env.clipboard.writeText` and posts a localized success or error notice), `openMergeReview` and `openCommitDiff`. State rebuilds use a sequence counter and are debounced and skipped while hidden; visibility changes, snapshot changes and active-editor changes trigger updates. `HistoryViewProvider.scrollToTop()` posts `scrollToTop` immediately when ready or queues it until the webview sends `ready`; `gitRebased.history.scrollToTop` (a dedicated up-to-top-bar SVG icon in the History view title bar, next to Refresh) focuses the view and calls it.
- `HistoryReviewPanels` opens one read-only webview panel per `(repo, commit, file)` reusing the `merge` bundle, handling `ready`, `close` and `locale`; `gitRebased.openHistoryView` focuses the History view and `gitRebased.history.refresh` refreshes repositories and reloads it.
- **Native history diff bridge**: VS Code's built-in Source Control Graph opens history item changes as normal diff/multi-diff editors whose `git:` URIs carry `{ path, ref }` query JSON (`Ke` in the built-in Git extension). `parseNativeGitObjectUri` accepts only commit-hash refs; `AppController.activeNativeMergeTargets()` inspects the active tab input (`TabInputTextDiff` or a duck-typed multi-diff `textDiffs` list) on tab/editor changes, resolves the repository through `snapshotForFile`, and verifies via cached `readCommitSummary` that the modified ref is a merge commit whose parents include the original ref. The result drives the `gitRebased.nativeMergeReviewAvailable` context key and `gitRebased.history.reviewNativeMerge` (contributed to `editor/title` when available), which opens the reviewed file directly or shows a quick pick for multi-diff tabs. The history-item context menu itself remains a proposed API (`scm/historyItem/context`), so this editor-title action is the stable integration point.

### 4.10 Branches view (`BranchesViewProvider` and controller)

- `BranchesViewProvider` is a webview view (`gitRebased.branchesView`) in the Git Rebased activity-bar sidebar next to the Git and History views. `gitRebased.branches.manage` focuses it (and pins the clicked repository when opened from the Git sidebar branch pill/settings menu); `gitRebased.branches.create` refreshes snapshots and shows an input box for a new branch name from the current HEAD (`validateInput` rejects empty, invalid and existing local names), then calls `performCreateBranch(root, name)`; `gitRebased.branches.filter` focuses the view and posts `focusFilter` (queued until the webview sends `ready`) to reveal and focus the search input; `gitRebased.branches.refresh` refreshes repositories and reloads the view. `AppController.buildBranchesState()` combines the shared pinned repository (`activeGitViewSnapshot`) with `readBranches`, the snapshot operation state and repository list.
- The provider posts `init`/`update`/`locale`/`focusFilter`, debounces state rebuilds on snapshot changes, skips updates while hidden, refreshes on visibility changes, and supports `refresh`, `selectRepo` (shared with Git/History views), `checkout` (returns `checkoutResult` with the outcome plus fresh state) and `resolveConflicts` (opens the Conflicts dialog). Branch checkout results carry the target and strategy so the drawer can open the conflict prompt, retry after errors, or close and show a toast.
- Since VS Code webview views are only resolved when shown, focusing the view from the branch pill, settings menu or command palette initializes it on demand; the drawer stays in the sidebar instead of opening a separate editor tab. Manifest contributions include the `gitRebased.branchesView` webview view, `gitRebased.branches.manage` in the command palette (also triggered from the Git sidebar branch pill and settings menu), and `gitRebased.branches.create` (plus icon, left of search), `gitRebased.branches.filter` (search icon) plus `gitRebased.branches.refresh` in the branches view title bar.

## 5. Webviews (`src/webview/`)

### 5.1 Conflicts dialog (`conflicts.ts`)

- State: locale/translator, `ConflictsState`, local view options (persisted via `vscode.getState()`), selection, visible row order.
- Renders the window title, operation summary (rich template with bold branch names), action row (Resolve All Simple Conflicts, eye view-options menu), table (head, collapsible Unresolved/Resolved sections, rows with hover/selected Accept/Revert actions, progress badges), empty/complete states, and footer (Close, Accept and Finish, Resolve Manually).
- Row interactions post `acceptSide`, `revertResolution`, `resolveManually`, `openFile`; context menus are built with a shared popover/menu helper.

### 5.2 Merge Revisions window (`merge.ts`)

- Stable shell: title strip, toolbar, header (with Show Details), three-pane grid, and footer. `renderAll()` rebuilds only the row cells and dynamic chrome.
- Layout: `.merge-work` is a 3-column grid (`1fr 1.25fr 1fr` → left pane, center scroll area, right pane). The center scroll area holds a flex row: sticky left gutter (controls + left line number + result line number), the editable result code column, and sticky right gutter (right line number + controls). This keeps gutters pinned during horizontal scrolling while all rows scroll vertically together.
- Scrolling: the center scroll container is the master; when synchronised, its `scroll` event mirrors `scrollTop`/`scrollLeft` onto the side panes, and wheel events over the side panes are forwarded to it. Turning sync off shows native scrollbars on the side panes and stops forwarding.
- Rows: built from `doc.buildRows()` grouped per unit and interleaved with collapsed placeholders from `doc.getVisibleEntries()`. Each editable result line is a block-level `contenteditable` cell carrying `data-unit-index` / `data-line-index`; gaps are `contenteditable="false"`.
- Editing:
  - Native typing and IME composition stay inside a cell; `beforeinput`/`input`/`composition*` handlers sync `cell.textContent` into `doc.setLineText`, and update highlights/buttons without rebuilding DOM.
  - Native typing over a selection spanning multiple cells is intercepted in `beforeinput` and routed through `doc.replaceRange`.
  - `Enter`, `Tab`, `Shift+Tab`, `Backspace`, `Delete`, copy, cut and paste are handled explicitly via `doc` operations and `renderAll`, restoring the DOM selection from `{unitIndex, lineIndex, col}` positions.
  - Undo/redo snapshots combine `doc.serialize()` with the current DOM selection. Typing bursts are coalesced with a 700 ms window; composition start and structural/choice actions push their own snapshots. Restoring a snapshot re-validates the document and re-expands collapsed runs if the caret target is hidden.
- Controls and highlights: `controlState`, `sideHighlightClass` and `resultHighlightClass` derive CSS classes from block type/choices/manual state; the same functions drive initial rendering and incremental updates after typing.
- Popovers: Show Details, blame results, settings menu, and context menu all use the shared positioning helper. Context menu items cover accept/resolve left/right, ignore, revert, compare with clipboard, Git blame, collapse and scroll sync.
- **Read-only review mode**: when `MergeInitState.mode` is `review`, `handleInit` builds `MergeDocument` with `reviewResultFromBase: true` (base lines are the merge result, left/right are the first/second parents) and the shell hides apply, magic, accept, save and apply controls, skips editing listeners and gutter control buttons, shows `First parent` / `Merge result` / `Second parent` headers, applies added/modified highlights to parent differences and `hl-resolved` to result lines that differ from both parents, and provides a Close button posting `{ type: 'close' }`. Binary files use a read-only notice instead of panes. Locale changes rebuild the review shell without capturing selection.
- Binary mode replaces the three-pane body with a selection card while keeping the title and footer shell.
- Locale changes rebuild the shell with the translator for the new locale, preserving document, history, expanded runs, binary selection, scroll position and selection.

### 5.3 Git Remotes dialog (`remotes.ts`)

- Single `RemotesApp` state machine: locale/translator, normalized `RemotesState`, selection (`repo` header or `remote`), an optional nested `modal` (`define`, `confirmRemove` or `fetch`) and a pending focus target. `render()` rebuilds the title, toolbar, table, footer and modal overlay from state; text input values are also mirrored into the modal state on every `input` event, and focus (element id + text selection) is captured/restored across host-driven re-renders.
- Table rows are built from repositories and remotes: repositories sorted by name, remotes sorted `origin` first then alphabetically. In multi-repository workspaces each repository gets a bold, selectable group row and its remote rows are indented; a single repository shows its remotes directly. Selection drives the toolbar **Remove**/**Edit** enabled state. Keyboard handling covers `↑`/`↓` row movement, `Insert` (add), `Enter`/`F2` (edit), `Delete` (remove confirmation) and `Esc` (cancel modal, otherwise close dialog). Row context menus are built with the shared popover helper.
- **Define Remote** modal:
  - Add opens with `origin` proposed when the target repository has no `origin`, otherwise an empty name; initial focus goes to the URL field when a name is proposed, else to the name field. Edit is prefilled with the remote's name and URL. *Fetch remote* is checked by default (matching IntelliJ's `GitDefineRemoteDialog`), and the repository name is shown under the title.
  - Client-side validation reports empty name, invalid Git ref name, duplicate name (excluding the edited remote's original name) and empty/option-like URL. Editing a field clears its error and the top error banner; errors focus the offending input.
  - An unchanged edit closes without any RPC (IntelliJ's `editRemote` returns before fetching when name and URL are unchanged).
  - Otherwise **OK** enters the `checking` phase and posts `checkUrl`; inputs and OK are disabled and a spinner appears inside the URL field while the host runs `git ls-remote`. On success the modal moves to `saving` and posts `addRemote`/`updateRemote`. On failure the raw Git error is shown under the URL, `checkFailedUrl` remembers the rejected URL and *Click OK again to use this URL anyway* is offered; a second OK for the same URL skips the check and submits.
  - `operationResult` for a matching request closes the modal on success (selecting the saved remote, showing a success toast or the fetch-failure warning) or shows a localized error banner and returns to `idle` on failure. Cancel/Escape abort an idle or checking modal; late responses for stale request ids are ignored.
- **Remove Remote** confirmation quotes the remote name and URL, focuses Cancel by default, disables buttons while `removeRemote` is in flight, and shows host errors inside the modal. **Fetch Remote** (from the row context menu) opens a blocking progress modal with a spinner; on failure it turns into an error state with a Close button. Toasts use the shared `showToast` helper.
- Host `startAction` messages (`add` with a repository root, `edit` with repository + remote name) open the corresponding modal; `update` and `locale` messages re-render while preserving selection, modal state and input focus.
- `focusComposer` moves focus (and the caret, at the end of the text) into `#gv-message` when it is enabled, used by the native **Commit** quick buttons; it is a no-op while the box is disabled by a pending operation or when no repository is open.

### 5.4 Git sidebar (`gitview.ts`)

- Single `GitViewApp`: locale/translator, `GitViewState`, per-repository drafts (`message`, `amend`, `unchecked` set, `selectedPath`, collapse flags, `collapsedDirs` set, amend backup) and a persisted display mode (`flat` or `tree`) in `vscode.getState()`; drafts are pruned against the active repository on every update. It also tracks a pending operation `{ requestId, kind, repoRoot }`, a request counter and a focus-restore target.
- `render()` rebuilds the view and restores focus/selection for the previously focused element id. Layout from top to bottom: header (repository dropdown or name, branch pill, upstream, ahead/behind chips, busy spinner), conflict banner, operation banner (localized summary, **Continue** when no conflicts remain, **Abort**), quick action bar (Fetch / Pull / Push / Remotes), changes section (toolbar + list) and the composer (amend row, message textarea, footer).
- The changes section supports two display modes toggled from the toolbar: a flat list (one row per file with its directory suffix) and a file tree. `src/core/changeTree.ts` builds the tree (`buildChangeTree` nests POSIX paths, sorts folders before files, and `collectTreeFiles` provides descendant files for folder checkbox state). Tree rows are indented with a `--gv-depth` custom property; folder rows collapse individually with state stored in the draft's `collapsedDirs` under `<group>:<dir>` keys, and tracked/untracked folders have tri-state checkboxes (conflict folders have none). **Expand All** clears both group and folder collapse state. Files are grouped into a **Merge Conflicts** subgroup (with a Resolve link) inside **Changes**, followed by tracked files and **Unversioned Files**; both groups use the selected display mode. Group and folder checkboxes derive checked/indeterminate state from the draft's unchecked set; while an operation is active selection is locked (all committable files checked and checkboxes disabled). Row clicks select a file and post `showDiff` (matching the built-in Git view's default `openDiffOnClick` behavior; repeated clicks in a double-click are ignored so only one diff opens; folder clicks toggle collapse; conflict row clicks post `resolveFile`), checkboxes toggle inclusion, and context menus use the shared popover helper (`Show Diff`, `Open File`, `Roll Back Changes...`; conflict rows `Resolve Manually...`, `Resolve Conflicts...`).
- Commit buttons are enabled only when there is no pending request, no conflict, a non-empty message and (for non-amend) at least one checked file; tooltips explain the reason. Checking **Amend** backs up the current message and prefills the last commit message if the box is empty; unchecking restores the backup when the message still equals the last commit message. The history menu fills the message from `recentMessages`.
- Submitting posts `{ type, requestId, ... }` with `kind` recorded for the busy label; `operationResult` matching the pending id clears pending state, may clear the repository draft (`clearDraft`), shows a priority-ordered toast (canceled → none, error → error, warning → warning, success → success) and renders the returned state. Late results with a different id still update the state but do not clear pending. The footer gear opens the settings menu (pull strategy check items post `setPullStrategy` with an optimistic local update, Manage Remotes, Refresh, Resolve Conflicts when applicable); the header dropdown posts `selectRepo`.
- Colors and surfaces come from `src/webview/styles/gitview.css`, built on the shared theme variables in `base.css` so dark, light and high-contrast VS Code themes work.

### 5.5 Git history view (`history.ts`)

- `HistoryApp` keeps the host `HistoryState`, per-commit expansion state, loaded merge file lists, loading/error sets, a `loadMore` pending flag and a focus/scroll restore target. `render()` rebuilds an optional header row (shown only for multi-repository workspaces as a repository switcher or for detached HEAD with a compact detached label; no commit count, normal current-branch pill or header for single-repository workspaces), compact single-line commit rows (chevron/merge icon, subject and right-aligned primary author), and expanded commit details plus inline file lists. Commit rows do not show hover overlays; details are revealed by manual expansion. Expanded `.hist-details` show the short hash in the former author slot followed by all authors (including co-authors from `Co-authored-by` trailers), date, merge badge and refs chips; **Load more** appears while `hasMore` is true, and `scrollToTop` resets `#hist-list` scroll position to 0.
- Right-clicking a row's subject or an expanded details short hash opens a one-item context menu (`Copy Commit Message` / `Copy Hash`) that posts `copyText` with `kind: 'message'` or `kind: 'hash'`; the row is left unexpanded.
- Clicking any commit row toggles expansion and posts `loadCommitFiles` lazily; `commitFiles` responses fill the file list or show an inline error with Retry. Merge-commit files post `openMergeReview` (read-only three-pane review) while regular-commit changed files post `openCommitDiff` (native two-pane diff). Repository selection posts `selectRepo`, locale changes re-render, and empty/no-repository states are localized.
- Colors and surfaces come from `src/webview/styles/history.css`, built on the shared theme variables in `base.css`.

### 5.6 Branches drawer (`branches.ts`)

- `BranchesApp` keeps `BranchesState`, the filter text, whether the filter bar is open (`filterOpen`, hidden by default and revealed by the host `focusFilter` message from the title-bar search command), per-section collapse flags (`Local Branches`/`Remote Branches`), modal state (`conflict` or `blocked`), a pending checkout request (request id, target, strategy) and focus-preserving rendering for the filter input. Because it runs in a narrow sidebar webview view, the layout is an optional header row, an optional filter bar with a clear/close icon button, and two vertically stacked collapsible sections inside a single scroll area (the view title supplies the panel heading, search icon and refresh icon; no separate window title, Close button or footer hint). The header row is omitted for single-repository workspaces because the current branch is already shown by the highlighted row; multi-repository workspaces show only the repository switcher button, and detached HEAD adds a compact detached label. Esc clears a non-empty filter first and closes the filter bar when empty.
- Branch rows use a compact single-line file-list layout (26px rows, 28px section headers): local rows show a branch/check icon, name, current badge, metadata with the upstream name plus `↑N` ahead / `↓N` behind or gone indicator (falling back to the commit subject when there is no tracking info), and an icon-only checkout button (`arrow-right`, `aria-label`/tooltip describing the action); remote rows show the display name, upstream badge when matching the current upstream, subject metadata and the same icon checkout button (tooltip notes when a local branch with that name already exists). Full names, tracking info and subjects are available in row/span tooltips. Double-clicking a row also checks out. Remote branch targets send `kind: 'remote'` with remote and branch.
- Busy state disables all checkout buttons and shows a spinner in the clicked row or modal. `conflict` results open a modal over the drawer listing overwritten files with **Stash and Switch** (smart), **Discard and Switch** (force, danger with irreversible warning) and **Cancel**, showing errors inline and allowing retry. `blocked` results open a modal explaining that an operation is in progress with **Resolve Conflicts...** (posts `resolveConflicts`) and Close. Toasts report success and stash-restore warnings; Esc cancels cancelable modals. Colors use the shared theme variables from `base.css` in `src/webview/styles/branches.css`.

## 6. Internationalization

- `src/shared/i18n.ts` holds complete `en` and `zh` catalogs typed against the English keys, a `{placeholder}` formatter, and a `.one/.other` plural helper used by both host messages and webview text.
- The host resolves the locale from `vscode.env.language` and the `gitRebased.language` setting, then sends `locale` plus structured state to webviews (no pre-translated strings in state, so runtime locale switches simply re-render). Toast/notice messages are localized by the host before sending.
- VS Code manifest strings (commands, views, configuration, welcome text, display name, description) are localized through `package.nls.json` and `package.nls.zh-cn.json`.

## 7. Testing strategy

1. **Vitest unit tests** — diff helpers, merge engine classification/decisions, simple conflict character merging, auto-merge, document editing/undo-friendly primitives, collapse, serialize/restore; change-tree nesting/sorting/collection (`test/changeTree.test.ts`); history log parsing, `Co-authored-by` co-author extraction, merge commit handled-file detection, regular commit changed-file listing with renames/root commits, and review content loading (`test/history.test.ts`); branch ref parsing, checkout conflicts, smart/force checkout, operation blocking, branch name validation, branch creation and merge (`test/branches.test.ts`); text metadata; git parsing; real temporary Git repositories for merge/rebase/cherry-pick/revert/binary/modify-delete flows; remote config parsing/sorting, name validation, URL checks and add/rename/set-url/remove/fetch against local bare repositories; porcelain v2 status parsing, worktree status reading, selective/amend commits, push with upstream setup, pull strategies, fetch-all and rollback (`test/operations.test.ts`).
2. **UI smoke tests** (`scripts/ui-smoke.mjs`, git view cases in `test/ui/gitview-ui-tests.mjs`) — build the real webviews, load them in Chrome via Playwright with a mocked VS Code API, and exercise every button, menu, keyboard shortcut, edit path, locale, and binary mode, including the Git Remotes dialog, Define Remote validation/URL-check/retry flows, remove confirmation, fetch modal, multi-repository layout, keyboard shortcuts, the Git sidebar (header/tracking, quick actions, pending states, operation results and toasts, selective commit, commit and push, amend prefill/restore, history, drafts, file selection, toolbar, context menus, group checkboxes/indeterminate, collapse, flat/file-tree display mode switching with folder collapse and tri-state folder checkboxes and saved-state restoration, conflict and operation banners, settings menu, repository switcher, empty states and runtime locale switch), and the Git history view plus read-only merge review (commit list and refs, lazy commit file loading with retry and load more, normal commit changed files opening native diff, merge handled files opening three-pane review, repository switching, locale, empty/detached states, read-only three-pane layout and binary review), plus the Branches sidebar drawer (collapsible local/remote lists and filter, tracking badges, direct remote/local checkout, conflict prompt with smart/force/cancel/retry, blocked prompt, repository switch, locale, detached/empty states and Git sidebar branch pill).
3. **Extension-host integration tests** (`test/integration/`) — launch a real VS Code instance with a conflicted repo and verify the extension activates, opens the Conflicts dialog automatically, runs commands, persists partial progress, reverts, stages, finishes merge/rebase, aborts, switches locale, handles binary conflicts, exercises the remotes workflow (dialog webview ready, URL checks, add with fetch, rename + set-url, fetch through the sidebar command, remove and localized dialog titles), and exercises the Git sidebar workflow against a local bare origin (webview ready, state building, fetch, pull fast-forward, selective commit, amend, commit + push, push, pull strategy setting, and pull conflict detection/blocking/abort), plus the native integration (manifest contributions for the `gitRebased` sidebar view and for `scm/title`, `scm/repository` and `editor/title`; `gitRebased.quick.fetch` / `push` / `pull` round-trips; `gitRebased.quick.commit` focusing the view) and the Git history flow (history view ready, merge commit state, handled file list, normal commit changed file list, review init content, review panel ready and close, native two-pane diff for a regular commit, plus a native `git:` diff tab detected as a merge target and its three-pane review opening) and the branch flow (branches sidebar view ready, local/remote branch lists, local switch, remote tracking checkout, branch creation, dirty conflict detection and force checkout, and merge shortcut clean/conflict handling).

## 8. Extending toward more JetBrains Git features

The separation above makes the next JetBrains-style features straightforward:

- Additional webviews (e.g. a log/branch popup, stash manager or multi-commit Push dialog) can reuse `RepoManager`, the shared protocol patterns (`requestId` + `operationResult`), `common.ts`, and the i18n catalogs. The remotes dialog/tree and the Git sidebar are templates for further IDEA-style tool windows; new one-click actions can be exposed through the same command + `scm/title` / `editor/title` / `scm/repository` menu pattern and the `quickBusy` guard.
- New merge capabilities (e.g. word-level inline diff, three-way merge settings) fit into `mergeEngine.ts` / `mergeDocument.ts` and are automatically covered by both host and webview bundles.
- Git operations beyond conflict handling belong in `src/core/git.ts` with thin `RepoManager` wrappers and controller commands.

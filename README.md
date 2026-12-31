# Git Rebased

[English](README.md) | [简体中文](README.zh-CN.md)

A VS Code extension that brings the JetBrains IDE Git workflow to Visual Studio Code. It adds a conflict list, a three-pane merge editor, remote and branch managers, a Git sidebar with a commit tool window, and a project switcher menu for recent projects and open-window switching. Quick Fetch / Pull / Push / Commit buttons are also placed directly on VS Code's built-in Source Control view and editor title bar (and optionally on the status bar, off by default).

![Merge Revisions window](docs/images/merge-dark-en.png)

![Git sidebar](docs/images/gitview-dark-en.png)

JetBrains and IntelliJ IDEA are trademarks of JetBrains s.r.o. This is an independent project and is not affiliated with JetBrains. All icons were drawn for this extension.

## Features

### Conflicts dialog

![Conflicts dialog](docs/images/conflicts-dark-en.png)

The Conflicts dialog opens automatically when a merge, rebase, cherry-pick, revert, patch apply or stash pop leaves conflicts behind. It can also be opened from the activity bar, the status bar or the command palette.

It shows the operation summary at the top (for example "Merging branch `jb/updates` into branch `jb/feature`"), with **Resolve All Simple Conflicts** next to it. Unresolved and resolved files are listed in separate sections. Each row has the file name, directory, a progress badge such as `1/2` for partially resolved files, and Accept buttons for **Yours** and **Theirs**. Right-clicking a row gives more actions: resolve manually, accept either side, revert a resolution, open the file. The footer has **Close**, **Accept and Finish** and **Resolve Manually**.

A resolved file is kept in the Resolved section until the operation finishes. Outside staging is picked up automatically, and **Revert Conflict Resolution** puts the file back into the unmerged state with Git conflict markers.

### Merge Revisions window

Opening a conflicted file shows the three-pane Merge Revisions window:

| Left | Center | Right |
| --- | --- | --- |
| Local copy (Yours), read-only | Editable merge result with its own gutter | Incoming copy (Theirs), read-only |

The three panes share row heights. Unchanged regions can be collapsed into `N unchanged lines` placeholders. Conflict rows have gutter controls to accept or ignore each side. Simple conflicts (for example both sides edited different parts of the same line) can be resolved with the magic wand button. Non-conflicting changes can be applied from the toolbar one side at a time or all at once.

The result pane is a small custom editor, not Monaco. You can type, select, copy/paste, undo/redo, use IME input and the usual editing keys. Editing a conflict area resolves it manually. `F7` / `Shift+F7` jump between changes, and `Ctrl+Cmd+→` / `Ctrl+Cmd+←` on macOS (`Ctrl+Alt+→` / `Ctrl+Alt+←` elsewhere) accept the left or right side of the block at the caret.

**Apply Changes** validates that all conflicts are resolved, writes and stages the file, closes the window and opens the next unresolved file (or returns to the Conflicts dialog). **Save and Close** writes the result without staging, saves the choices and manual edits, and keeps the file open in the Conflicts list with its progress badge. Binary conflicts show a card to keep one side. **Show Details** shows revision metadata for either side, and the context menu includes Git blame and compare with clipboard.

Resolutions are tracked in workspace state, so they survive window reloads. In a rebase the local branch being replayed is shown on the left and the upstream side on the right.

The same three-pane layout is reused in read-only mode by the Git history view to review files handled by a merge commit: first parent on the left, merge result in the center and second parent on the right.

![Merge review](docs/images/merge-review-dark-en.png)

### Git sidebar and commit tool window

The **Git Rebased** activity-bar container has four views: **Git**, **Merge Conflicts**, **Remotes** and **History**. The Git view has:

- Repository header with repository switcher (multi-root workspaces), branch pill (or `detached HEAD`), upstream and ahead/behind counts.
- One-click **Fetch**, **Pull**, **Push** and **Remotes** buttons. Pull follows `gitRebased.pullStrategy` (merge, rebase or fast-forward only). Push sets the upstream to `origin` (or the first remote) when the branch has none. The button tooltips explain why a button is disabled.
- Conflict banner with **Resolve**, and an operation banner with **Continue** (when no conflicts remain) and **Abort**.
- Changes list with **Changes** (including a **Merge Conflicts** subgroup) and **Unversioned Files**. The toolbar switches between a flat list and a file tree; folders in tree mode can be collapsed individually and have tri-state checkboxes. Groups can be collapsed and have select-all checkboxes with an indeterminate state. Clicking a file row selects it and opens its diff (conflict rows open Merge Revisions), matching VS Code's built-in Git view. The toolbar can refresh, roll back the selected file, show its diff, switch the display mode, and expand or collapse all. The context menu has Show Diff, Open File and Roll Back Changes.
- Commit box with **Amend last commit**, commit message history, **Commit** and **Commit and Push...**. Only checked files are committed; unchecked files that were staged before are unstaged first. Drafts (message, amend state, unchecked files, selection, collapsed groups and folders) are saved per repository and cleared after a successful commit; the flat/file-tree display mode is also remembered across reloads.
- The gear menu switches the pull strategy and opens remotes, conflicts or refresh.
- The view title bar keeps **Refresh**, **Manage Remotes...**, **Show Conflicts** and the new **Merge Branch...** shortcut. **Merge Branch...** lets you pick a local or remote branch to merge into the current branch; conflicting merges open the Conflicts dialog with the usual Merge Revisions / Continue / Abort flow.

While a merge or rebase is in progress, file checkboxes are disabled and all committable files are included, so finishing the operation commits the resolved result. Rollback restores tracked files, removes new or untracked files, refuses conflicted files and asks for confirmation first.

### Git history and merge review

The **History** view lists commits reachable from the current branch as compact single-line rows showing the subject and primary author aligned on the right. Expand a commit to view its details—the short hash in the former author slot, all authors (including co-authors from `Co-authored-by` trailers), date, merge badge and branch/tag refs—followed by its files. Right-click a commit subject to copy the commit message, or right-click the expanded short hash to copy the full hash. Use **Load more** for older commits. Single-repository workspaces show the commit list directly; multi-repository workspaces add only a repository switcher row, and detached HEAD shows a compact detached label. Expand any commit to show its details and files. Normal commits show changed files (including renames; root commits show all added files) and clicking a file opens it in VS Code's native two-pane diff editor. Merge commits list the files handled by that merge—files whose merged result differs from all parents plus files modified on both sides since the merge base—and clicking a file opens a read-only three-pane **Merge Review** window with the first parent on the left, the merge result in the center and the second parent on the right. Binary merge files show a notice instead of text panes. The History view title bar has a **Scroll to Top** button and a Refresh button, and **Git Rebased: Show Git History** focuses the view.

When you open a file under a merge commit in VS Code's built-in Source Control Graph (or view the commit's changes) and the native diff editor appears, its title bar shows **Open Merge Review (Three-Pane)**. Clicking it opens that file in the read-only three-pane review; for a multi-diff editor a quick pick lets you choose the file. The history node context menu itself is not available to third-party extensions on stable VS Code (proposed API), so this editor action is used instead.

![Git history and merge review](docs/images/history-dark-en.png)

### Branch management

Open the **Branches** drawer in the **Git Rebased** sidebar from the branch pill at the top of the Git view, the commit options menu, or **Git Rebased: Show Branches**. The drawer uses compact single-line file-list rows and lists **Local Branches** and **Remote Branches** as two collapsible sections with current and upstream badges and upstream ahead/behind status. The current branch is marked by the highlighted row, so single-repository workspaces omit the repository/current-branch header; a repository switcher row appears only in multi-repository workspaces, and detached HEAD shows a small detached label. The view title bar has a new-branch icon, a search icon that opens the branch filter and a refresh icon; Esc clears the filter first and then closes it.

- **New branch**: click the plus icon left of the search icon in the Branches view title bar, enter a name, and the extension creates a branch from the current HEAD and switches to it. Empty or invalid names and duplicates of existing local branches are rejected while typing; creation is blocked with a prompt while a merge, rebase, cherry-pick, revert or other operation is in progress.
- **Quick checkout**: click the arrow icon button at the end of a branch row or double-click a branch. Remote branches create a local tracking branch when no local branch with that name exists; if a local branch with the name already exists, it is switched to.
- **Conflict handling**: if switching would overwrite local changes, a prompt over the drawer lists the affected files and offers **Stash and Switch** (stashes tracked and untracked changes, switches, then restores them; if restoring conflicts, the Conflicts dialog opens) or **Discard and Switch** (drops local changes, cannot be undone). While a merge, rebase, cherry-pick, revert or other operation with conflicts is in progress, switching is blocked with a prompt to open the Conflicts dialog.
- Local changes that do not conflict with the target branch are carried over by Git as usual.

![Branches drawer](docs/images/branches-dark-en.png)

### Quick actions on the native Git UI

The same Fetch / Pull / Push / Commit actions are appended to VS Code's built-in Git interface. The built-in Git extension is not modified or replaced; these are ordinary contributed commands and menu items placed next to its own actions.

| Where | Contribution point | Shown when | Buttons | Turn off with |
| --- | --- | --- | --- | --- |
| Source Control title bar (Changes header) | `scm/title` | built-in Git is the active SCM provider, a repository is open, `showScmActions` is on | Fetch, Pull, Push, Commit | `gitRebased.showScmActions: false` |
| Source Control repository context menu | `scm/repository` | built-in Git provider, repository open | Fetch All Remotes, Pull, Push, Commit... | — |
| Editor title bar | `editor/title` | repository open, `showEditorActions` is on | Fetch, Pull, Push, Commit | `gitRebased.showEditorActions: false` |
| Status bar next to the branch widget | `StatusBarItem`s | active repository, `showStatusBarActions` is on | Fetch, Pull, Push, Commit | Off by default; `gitRebased.showStatusBarActions: true` to show |

The Source Control entries use the built-in `scmProvider == git` condition, so they disappear with other SCM providers. The editor and status-bar buttons work through the extension's own Git layer.

A few examples:

- Click Fetch, Pull or Push in the Source Control title bar. A progress notification appears while the command runs, then an information notification with the result, or an error notification if it failed.
- If Pull produces conflicts, the Conflicts dialog opens and the error notification tells you to resolve them. After resolving, finish from **Accept and Finish** or the **Continue** button in the Git sidebar.
- Click the commit icon in the editor title bar or Source Control title bar (or in the status bar when it is enabled). The Git sidebar opens and the commit message box gets focus at the end of the current draft.
- When status-bar quick buttons are enabled, the clicked icon becomes a spinner while it runs, the other quick buttons are disabled, and the branch widget updates when the operation ends.
- In a multi-root workspace, right-click a repository in the Source Control Repositories view to run an action on that repository.
- Detached HEAD, missing remotes or missing upstream branches show a localized error instead of failing silently.
- All four commands (`gitRebased.quick.fetch`, `gitRebased.quick.pull`, `gitRebased.quick.push`, `gitRebased.quick.commit`) can be found in the command palette and bound to custom shortcuts.

The attached contributions and implementation notes are written up in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#46-case-study-attaching-quick-actions-to-the-built-in-git-extension).

### Project switcher menu

VS Code does not expose a stable extension API for adding a custom dropdown to the top-left of the window title bar (that area is reserved for built-in menus, navigation and the command center), so the switcher is a native quick pick menu at the top of the main window. Open it from the project button in the editor title bar (shown by default; turn off with `gitRebased.showProjectSwitcher`) or from the **Switch Project...** command in the command palette, which you can bind to your own shortcut. There is no extra sidebar or activity-bar entry.

To get the project button into the window title bar itself, VS Code can move editor actions to the title bar: run **View: Move Editor Actions to Title Bar** (`"workbench.editor.editorActionsLocation": "titleBar"`) or the **Git Rebased: Use Project Switcher in Title Bar** command. The button then appears in the title bar on the right next to VS Code's own editor actions; set `gitRebased.showEditorActions: false` if you only want the project button there.

- **Open Windows** (at the top of the menu) lists every currently open VS Code window where the extension is active (across all profiles of this VS Code installation), with the current window marked. Selecting another window focuses it.
- **Recent Projects** uses VS Code's own Recently Opened list (the same data as the Welcome page's Recent section), followed by projects recorded by the extension. History also keeps a copy in `<User>/.git-rebased`, shared across windows and profiles, shows at most 10 entries and hides projects that are already in the Open Windows list. Pressing Enter opens the project in a new window; each row also has inline buttons to open it in the current window and to remove it.

### Remotes

![Git Remotes dialog](docs/images/remotes-dark-en.png)

The Remotes view lists each repository with its remotes, with `origin` first. From there you can add, fetch, edit and remove remotes, or copy a remote URL from the context menu.

The Git Remotes dialog has a two-column Name / URL table with Add, Remove and Edit buttons. The Define Remote modal validates names and URLs, checks the URL with `git ls-remote` before saving, proposes `origin` when the repository has no origin, and can fetch the new remote after saving. Removing a remote asks for confirmation first. Changes made in a terminal are picked up because `.git/config`, refs and `FETCH_HEAD` are watched.

### Language

The UI and notifications follow the VS Code display language: Simplified Chinese for `zh-*`, English otherwise. The `gitRebased.language` setting can force `en` or `zh` without a reload. Command titles and settings descriptions come from `package.nls.json` and `package.nls.zh-cn.json`.

## Installation

From the VS Code Marketplace, search for **Git Rebased** (publisher `thinkdream`), or install the VSIX:

```bash
pnpm install
pnpm run package
code --install-extension git-rebased-0.7.4.vsix
```

To run from source, open this folder in VS Code and use the **Run Extension (Demo Repo)** launch configuration. It builds the extension and opens `.demo-repo`, which contains sample hard, simple and binary conflicts. `pnpm run demo:repo` recreates that folder. `pnpm run watch` starts a watch build.

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `gitRebased.language` | `auto` | `auto` follows VS Code; `en` or `zh` forces the panel and notification language |
| `gitRebased.autoOpenConflicts` | `true` | Open the Conflicts dialog automatically when conflicts are found |
| `gitRebased.autoApplyNonConflicting` | `false` | Apply non-conflicting changes when a Merge Revisions window opens |
| `gitRebased.collapseUnchangedFragments` | `true` | Initial state of Collapse Unchanged Fragments |
| `gitRebased.synchronizeScrolling` | `true` | Initial state of Synchronize Scrolling |
| `gitRebased.showResolvedFiles` | `true` | Initial state of Show Resolved Files |
| `gitRebased.pullStrategy` | `merge` | Pull strategy: `merge` (`--no-rebase`), `rebase` (`--rebase`) or `ff-only` (`--ff-only`) |
| `gitRebased.showScmActions` | `true` | Show Fetch / Pull / Push / Commit in the Source Control title bar |
| `gitRebased.showEditorActions` | `true` | Show Fetch / Pull / Push / Commit in the editor title bar |
| `gitRebased.showProjectSwitcher` | `true` | Show the project switcher button (recent projects and window actions) in the editor title bar |
| `gitRebased.showStatusBarWidget` | `false` | Show the branch widget and conflict indicator in the status bar |
| `gitRebased.showStatusBarActions` | `false` | Show Fetch / Pull / Push / Commit next to the status-bar branch widget |

## Commands

| Command | Description |
| --- | --- |
| `Git Rebased: Show Conflicts` | Open the Conflicts dialog for the active repository |
| `Git Rebased: Resolve Manually...` | Open Merge Revisions for a conflicted file |
| `Git Rebased: Resolve All Simple Conflicts` | Resolve all files that only contain simple conflicts |
| `Git Rebased: Accept Yours / Accept Theirs for Current File` | Take one side for the active or picked conflicted file |
| `Git Rebased: Accept and Finish` | Finish the current Git operation when nothing is unresolved |
| `Git Rebased: Abort Merge / Rebase...` | Abort the operation after confirmation |
| `Git Rebased: Refresh Conflicts` | Re-inspect all repositories |
| `Git Rebased: Open Git View` | Focus the Git sidebar view |
| `Git Rebased: Show Git History` | Focus the History view |
| `Git Rebased: Open Merge Review (Three-Pane)` | Open the file in the active native merge-commit diff in the read-only three-pane review |
| `Git Rebased: Refresh Git History` | Refresh repositories and reload the History view |
| `Git Rebased: Scroll History to Top` | Scroll the History commit list back to the top |
| `Git Rebased: Fetch All Remotes` | Quick action: `git fetch --all` |
| `Git Rebased: Pull` | Quick action: pull with `gitRebased.pullStrategy` |
| `Git Rebased: Push` | Quick action: push the current branch |
| `Git Rebased: Commit...` | Quick action: open the Git sidebar and focus the message box |
| `Git Rebased: Merge Branch...` | Pick a local or remote branch and merge it into the current branch |
| `Git Rebased: Show Branches` | Focus the Branches drawer in the Git Rebased sidebar |
| `Git Rebased: Refresh Branches` | Refresh repositories and reload the Branches drawer |
| `Git Rebased: Manage Remotes...` | Open the Git Remotes dialog |
| `Git Rebased: Add Remote...` | Open the Git Remotes dialog with Define Remote |
| `Git Rebased: Refresh Remotes` | Refresh the Remotes view and dialog |
| `Git Rebased: Switch Project...` | Open the project switcher quick pick (recent projects and window actions); also available as the project button in the editor title bar |
| `Git Rebased: Use Project Switcher in Title Bar` | Set `workbench.editor.editorActionsLocation` to `titleBar` so editor actions (including the project button) appear in the window title bar |

Tree item actions (accept a side, revert resolution, open file, fetch/edit/remove remote, copy remote URL) appear on tree rows and view title bars.

## Notes and limitations

- The merge engine works on lines, with a character-level merge for simple conflicts. Edits that overlap on the same characters are hard conflicts. Binary files can only be kept from one side.
- The center pane is a custom editor: it supports editing, selection, clipboard, undo/redo, auto-indent and IME, but not syntax highlighting, multiple cursors or find/replace.
- Apply Changes requires all conflicts in the file to be resolved. If a hook, missing Git identity or empty commit makes `--continue` fail, the Git error is shown and the operation stays open.
- Conflict detection watches `.git` and workspace files. If a filesystem misses events, use the refresh command.
- Multiple repositories in a multi-root workspace are each inspected. Palette commands use the active editor's repository or ask with a quick pick.
- Git commands run with `GIT_TERMINAL_PROMPT=0`. Network operations have timeouts (`ls-remote` 20 s, `fetch` 120 s). Read-only queries use `GIT_OPTIONAL_LOCKS=0` so background refreshes don't take the index lock from other Git commands.
- The remotes dialog edits the fetch URL. A separate push URL is kept by Git and shown in the sidebar tooltip, but is not edited there.
- In untrusted workspaces Git commands are disabled and a warning is shown.
- Tested on macOS with Git 2.54 and VS Code 1.151. The code only uses standard Node, VS Code and Git features and should also work on Linux and Windows.

## Development

Requirements: Node.js 20+, pnpm 10, Git, VS Code 1.85+.

```bash
pnpm install
pnpm run typecheck         # TypeScript strict check
pnpm test                  # Vitest unit and Git tests
pnpm run test:ui           # Playwright UI smoke tests for the webviews (uses local Chrome)
pnpm run test:integration  # Extension-host tests in a real VS Code instance
pnpm run check             # typecheck + unit tests + build
pnpm run test:all          # check + UI smoke + integration
pnpm run screenshots       # regenerate docs/images from the UI harness
```

Set `CHROME_PATH` if Chrome is not at the default macOS location. The integration tests download VS Code with `@vscode/test-electron` and use a temporary repository, so they need a display (on Linux CI use `xvfb-run`).

Source layout:

```
src/core      merge engine, document model, Git plumbing, worktree status, operations
src/shared    protocol types, i18n catalogs, shared validation
src/host      extension-host code: controller, repo manager, panels, trees, git view provider
src/webview   browser UIs: conflicts, merge, remotes, gitview
test          Vitest tests, UI harness and fixtures, integration suite
scripts       build, screenshots, UI smoke, demo repo
docs          architecture guide and images
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for module boundaries, the merge algorithm, the editable result model, the Git sidebar protocol and the native quick-action case study. Chinese version: [docs/ARCHITECTURE.zh-CN.md](docs/ARCHITECTURE.zh-CN.md). Release steps are in [PUBLISHING.md](PUBLISHING.md).

## License

[Apache License 2.0](LICENSE)

# 架构说明

[English](ARCHITECTURE.md) | [简体中文](ARCHITECTURE.zh-CN.md)

Git Rebased 分为四层，依赖方向严格单向：

```
src/shared  ◄──────────────┐
   ▲                       │
src/core（纯 TS）           │
   ▲                       │
src/host（VS Code API）─────┘   src/webview（浏览器打包产物）
                                  │
                         引用 src/core + src/shared
```

- `src/core` 与 `src/shared` **不依赖** VS Code 或 DOM（`src/shared/protocol.ts` 仅引用核心层的类型）。它们可以运行在 Node、Vitest 以及浏览器打包产物中。
- `src/host` 只能运行在 Node/VS Code 宿主中，由 esbuild 打包为 `dist/extension.js`（`platform: node`、`format: cjs`，`vscode` 作为 external）。
- `src/webview` 只运行在浏览器中，打包为 `dist/webview/conflicts.{js,css}`、`dist/webview/merge.{js,css}`、`dist/webview/remotes.{js,css}`、`dist/webview/gitview.{js,css}`、`dist/webview/history.{js,css}` 与 `dist/webview/branches.{js,css}`。冲突与合并产物各自包含一份纯合并引擎副本，因此编辑与冲突操作即时完成且无需联网；远程仓库、历史记录与分支视图产物只需要共享规则与协议代码，Git 侧边栏产物还包含纯文件树构建辅助模块。

## 1. 合并引擎（`src/core/mergeEngine.ts`、`src/core/diff.ts`）

引擎从 `base`、`left`（你的版本）与 `right`（对方版本）三个行数组计算出对齐的三方合并块。

### 1.1 行级与字符级差异

- `computeLineChanges(base, side)` 使用 jsdiff 的 Myers `diffArrays`，把相邻的删除/新增部分合并为 `{ baseStart, baseEnd, sideStart, sideEnd }` 替换更改。base 区间为空表示插入，side 区间为空表示删除。`diff.ts` 还提供单行的字符级更改 `computeTextChanges`。

### 1.2 合并为块

两侧的更改通过并查集合并。两个更改在 base 区间上“相互作用”时归入同一组：

- 非空区间 vs 非空区间：`a.start < b.end && b.start < a.end`（重叠）；
- 插入点 `p` vs 非空区间 `[s, e)`：仅在严格位于内部时（`s < p < e`）归组；
- 两个插入点位于同一 base 位置的插入：归组。

位于另一侧替换区间边界上的插入会保持为独立块，从而可以干净地合并。一侧的大范围更改可以把另一侧的多个更改聚合到一起（例如右侧替换了 3 行，而左侧修改其中两行）；块内某一侧的内容通过切片公式提取，包含该侧在区间内的更改以及夹在其中的未更改 base 行。

块按 `(baseStart, baseEnd)` 排序，因此位置 `p` 的插入块排在从 `p` 开始的替换块之前。每个块保存 `baseLines`、`leftLines`、`rightLines`（某一侧在该 base 区间展示的内容；若该侧未改动此区间则为未更改的 base 行）。

### 1.3 块分类

- 仅左侧更改 → `left`
- 仅右侧更改 → `right`
- 两侧都更改且结果相同 → `identical`
- 两侧都更改且结果不同 → 尝试 `mergeSimpleLines`：
  - 两侧替换的行数与 base 区间行数相同（保持行数且非空）；
  - 对每一行调用 `mergeLineChars`：用 `diffChars` 计算两侧相对 base 的字符更改，去除完全相同的更改，再两两检查是否相互作用。兼容的更改（包括位于另一更改边界上的插入）一起应用；相互重叠的不同更改返回 `null`；
  - 所有行都能合并 → `simple`，并保存 `mergedLines`；
  - 否则 → `conflict`。

### 1.4 决策与结果计算

每个块保存 `leftChoice` / `rightChoice`（`pending | accepted | ignored`）、`simpleMerged` 与 `manual`。`getBlockResultLines(block)` 是结构化结果的唯一来源：

- `left` / `right`：已接受时取该侧内容，否则取 base 行；
- `identical`：两侧均接受时应用一次，否则取 base；
- `simple`：`simpleMerged` 时取 `mergedLines`，否则取已接受一侧，否则取 base；
- `conflict`：取已接受一侧，否则取 base。

操作：

- `acceptSide(block, side)`：接受该侧；对冲突块会同时把另一侧标记为忽略（从而解决冲突）。
- `ignoreSide(block, side)`：忽略该侧。对已合并的简单冲突，忽略一侧会保留另一侧的接受结果。冲突两侧都忽略时保留 base 行并视为已解决。
- `ignoreBlock`：忽略两侧。
- `resolveSimple`：把简单块标记为字符合并解决。
- `resetBlock`：恢复为待定状态。
- `applyNonConflicting(scope)`：按 `left` / `right` / `all` 接受仅左侧、仅右侧或完全相同的块；冲突与简单冲突永远不会被触碰（与 JetBrains 行为一致）。
- `acceptAllConflicts(side)`：把所有冲突块都解析为某一侧。

当冲突/简单块被手动编辑、已字符合并、已接受某一侧或两侧均忽略时，`isBlockResolved` 为真。`summarizeBlocks` 统计 `changes`（每一侧的更改各计一次；相同更改计一次）、总冲突数与剩余冲突数、简单冲突数。

`autoMergeFile` 供“解决所有简单冲突”使用：仅当所有块都是非冲突或简单冲突（无硬冲突、非二进制）时才返回完整合并结果，同时应用所有非冲突更改并合并所有简单冲突。

## 2. 可编辑文档（`src/core/mergeDocument.ts`）

合并窗口在手动编辑后不会重新从块渲染，而是维护一组**单元（units）**：

- `equal`：一行未更改的 base（左右为该行，结果初始也为该行）；
- `block`：一个合并块（左右取块中的行，结果由块决策决定）；
- `manual`：插入在未更改区域中的仅结果行（左右为空）。

每个单元按 `rowCount = max(leftLines.length, resultLines.length, rightLines.length)` 生成显示行并顶部对齐；较短的窗格产生空行单元。三个窗格的行号在整个单元列表上连续计算，因此空行与折叠区间都不会破坏行号对齐。

### 编辑模型

- **手动编辑基于行**：输入会更新该行的单元；`Enter`、`Tab`、`Backspace`、`Delete`、选区替换、粘贴和剪切全部通过 `replaceRange(start, end, text)` 完成，位置为 `{ unitIndex, lineIndex, col }`。
- 单行编辑留在当前单元内；跨行替换会把受影响的行合并进起始单元，清空中间单元的结果行，保留结束行的后缀，并移除空的 `manual` 单元。
- 修改块单元会设置 `block.manual = true`，表示手动解决冲突，并使其行号槽按钮变为非激活状态。之后执行接受/忽略/应用会清除 `manual` 并从结构化结果重新同步该单元。
- 原生 contenteditable 输入与输入法组合输入通过 `setLineText` 同步；结构性按键在 Webview 中通过 `replaceRange` 处理，确保跨单元格选区保持一致。
- `serialize()` 保存块选择以及每个单元的类型与文本；`restore()` 会验证保存的结构是否仍匹配重新构建的块模型（块数量、base 行、equal 单元的 base 索引一致）。无效或过期的状态会被安全拒绝。

### 折叠与持久化

- `getVisibleEntries(collapse, expandedRuns, context=2)` 把长度超过 `2 * context + 1` 的连续未更改 `equal` 单元折叠为 `{ hiddenCount, runKey }` 占位条目；`getHiddenUnitIds` 返回隐藏的单元 id，而 `buildRows(hidden)` 仍会推进行号。
- 序列化状态也用于**保存并关闭**的部分会话（保存在 `workspaceState` 中）。

## 3. Git 层（`src/core/git.ts`、`src/core/text.ts`）

- `runGitBuffer` 不经 shell 直接启动 `git`，设置 `LC_ALL=C`、`GIT_TERMINAL_PROMPT=0`、`GIT_OPTIONAL_LOCKS=0`（使 `git status` 等只读查询不会占用索引锁而与写命令竞争），可通过 stdin 输入（用于 `update-index --index-info`），并用 Buffer 收集 stdout（blob 可能为二进制或很大）。
- `inspectRepo(root)` 运行 `git status --porcelain=v2 -z --branch --untracked-files=no` 与 `git ls-files -u -z`，然后检查绝对 git 目录：
  - `rebase-merge/` 或 `rebase-apply/`（存在 `applying` 时为 `am`，否则为 `rebase`），
  - `MERGE_HEAD`、`CHERRY_PICK_HEAD`、`REVERT_HEAD`，
  - 存在未合并条目但无操作标记时归为 `generic`。
  - 分支标签来自 `MERGE_MSG`（`extractMergeSource`）、`rebase-merge/{head-name,onto,stopped-sha}`、`REBASE_HEAD`、提交哈希或 `git name-rev`。签名包含操作类型、相关哈希以及索引 mtime，因此外部操作也能被识别。
- **阶段映射**：`mapStagesForKind` 返回 `{base: 第 1 阶段, left: 第 2 阶段, right: 第 3 阶段}`；但在变基期间 `left = 第 3 阶段`（被重放的本地提交）、`right = 第 2 阶段`（上游）。缺失阶段代表被删除的一侧。
- `loadMergeInputs` 用 `git cat-file blob` 读取 blob，通过 NUL 字节检测二进制，用 `decodeText` 解码文本（UTF-8、BOM、CRLF 检测、统一为 LF 行）并记录格式元数据；缺失一侧视为空行数组。
- **写入**：
  - 文本结果：`serializeText(lines, meta)`（行数组为空时写出空文件），写入工作区文件后执行 `git add -- path`；
  - 删除结果：删除文件并执行 `git rm -f --ignore-unmatch`；
  - 二进制/整侧选择：写入原始 blob Buffer 后 `git add`，若该侧缺失则删除；
  - **保存并关闭**：仅写工作区文件（不暂存）。
- **还原**：先 `git rm --cached -q -f --ignore-unmatch`，再把原始各阶段条目输入 `git update-index --index-info`，最后 `git checkout --conflict=merge -- path` 重建冲突标记。
- **完成操作**：`continueOperation` 对合并执行 `git commit --no-edit`，对变基/拣选/还原/am 执行 `git -c core.editor=true <op> --continue` 并设置 `GIT_EDITOR=true` / `GIT_SEQUENCE_EDITOR=true`。`abortOperation` 执行对应的 `--abort`。
- **元数据**：`getRevisionInfo` 通过 `git log -1 --format=...` 读取提交元数据；`getBlameInfo` 解析 `git blame -L n,n --porcelain <ref>`。

### 3.1 远程仓库底层操作

- `git.ts` 中的 `readRemotes(root)` 解析 `git config --null --get-regexp '^remote\.'`（第一个 `remote.<name>.url` 作为获取 URL，可选的 `pushurl` 单独保留），过滤没有 URL 的条目并用 `compareRemoteNames` 排序（`origin` 最前，其余按码点顺序）。结果属于 `RepoInspection.remotes`，因此也进入每个快照。
- `src/core/remotes.ts` 以真实 Git 命令封装远程仓库修改与网络检查，并统一使用 `--` 结束选项：`git remote add -- <name> <url>`、`git remote rename -- <old> <new>`、`git remote set-url -- <name> <url>`、`git remote remove -- <name>`、`git fetch -- <name>`（120 秒超时）与 `git ls-remote -- <url>`（20 秒超时，返回 `{ ok, error? }`）。`runGitBuffer` 新增可选 `timeoutMs`，超时会终止子进程并抛出 `GitError`（`allowFailure` 时返回失败结果）。
- `isValidRemoteName` 位于 `src/shared/remoteRules.ts`，使宿主与浏览器产物使用同一套 Git 引用名称规则校验名称（禁止空名称、以 `-` 开头、空白或控制字符、`..`、`@{`、`~^:?*[\`、空路径组件、以 `.` 开头或 `.lock` 结尾的组件）。

### 3.2 工作区状态与操作（`src/core/worktree.ts`、`src/core/operations.ts`）

- `readWorktreeStatus(root)` 运行 `git status --porcelain=v2 -z --branch --untracked-files=all` 与 `git log -1 --format=...`，生成 `{ branch, detached, hasHead, upstream?, ahead, behind, files, lastCommit? }`。`parsePorcelainV2Status` 是纯解析器，处理分支头（`# branch.oid`、`branch.head`、`branch.upstream`、`branch.ab`）、普通更改（`1 `）、带 NUL 分隔原路径的重命名/复制（`2 `）、未合并条目（`u ` → `conflicted`）与未跟踪文件（`? ` → `untracked`）。每个文件包含 `{ path, origPath?, status, staged, hasUnstaged }`，列表按路径排序。
- `commitChanges(root, { message, amend, paths, forceAll })` 会修剪并校验提交消息、重新读取最新工作区状态、拒绝未解决冲突与空选择（修改上次提交除外），先将已暂存但未选中的文件取消暂存（首个提交前使用 `git rm --cached`），再用 `git add -A -- <path>` 暂存每个选中路径（重命名只传新路径），最后执行 `git commit [--amend] -m <message>`。返回 `{ hash, shortHash, subject, message }`，失败时抛出带稳定错误码的 `OperationError`（`EMPTY_MESSAGE`、`NO_CHANGES`、`UNRESOLVED_CONFLICTS`、`DETACHED_HEAD`、`NO_REMOTE`）。
- `pushChanges(root)` 要求处于分支上（分离 HEAD 会被拒绝），有上游时执行 `git push`，否则选择 `origin`（或第一个远程仓库）执行 `git push --set-upstream -- <remote> <branch>`，返回 `{ pushed, branch, remote?, setUpstream }`。`pullChanges(root, strategy)` 将 `merge` / `rebase` / `ff-only` 映射为 `git pull --no-rebase` / `--rebase` / `--ff-only`。`fetchAllRemotes(root)` 要求至少有一个远程仓库，并带超时执行 `git fetch --all`。`rollbackPaths(root, paths)` 会删除未跟踪文件、移除新增并暂存的文件（`git rm -f` 加删除文件）、通过 `git restore --source=HEAD --staged --worktree -- <path>` 恢复已跟踪文件（已暂存的重命名会删除新路径并恢复原路径），并拒绝冲突路径。

### 3.3 分支管理（`src/core/branches.ts`）

- `readBranches(root)` 为 `refs/heads` 与 `refs/remotes` 运行 NUL 分隔格式的 `git for-each-ref`，并结合 `readRemotes` 与 `git symbolic-ref --short -q HEAD`。纯解析函数 `parseLocalBranchRefs`（从 `%(HEAD)` 获取当前标记，解析 upstream、`%(upstream:track,nobracket)` 的 `ahead`/`behind`/`gone`、subject、日期）与 `parseRemoteBranchRefs`（跳过 `origin/HEAD` 之类的符号引用，依据配置的远程名称拆分 `remote`/`branch`，计算 `currentUpstream` 与 `localExists`，`origin` 优先再按字母排序）便于单元测试。本地分支排序时当前分支置顶。
- `checkoutBranch(root, target, strategy)` 解析目标（本地为 `refs/heads/<name>`；远程为 `refs/remotes/<remote>/<branch>`，不存在同名本地分支时创建跟踪分支，否则切换到已有本地分支）。它先读取 `HEAD`，并在 `inspectRepo` 检测到进行中的操作或未解决冲突时拒绝切换（`BLOCKED` 并带操作类型）。`direct` 执行 `git switch`（或 `git switch --create <local> --track <remote>/<branch>`），覆盖类错误由 `parseCheckoutConflictPaths` 解析为带 `CONFLICT` 与文件列表的 `BranchCheckoutError`。`smart` 使用 `git stash push --include-untracked` 暂存，切换后用 `git stash pop --index` 恢复，仅在索引冲突时回退到普通 `git stash pop`；恢复产生的冲突作为 `stashConflictPaths` 返回。`force` 在切换前执行 `git reset --hard HEAD` 与 `git clean -fd`。其他失败映射为 `NOT_FOUND` 或 `FAILED`。
- `AppController.branchCheckout` 将这些结果映射给 Webview：`ok`（附本地化消息；存在暂存恢复冲突时还会刷新并打开冲突对话框）、带路径的 `conflict`、带操作类型的 `blocked` 或 `error`。成功切换始终触发 `manager.refresh('action')`，从而更新所有视图。
- `mergeBranch(root, ref, branchLabel)` 拒绝分离 HEAD（`DETACHED`）、进行中的操作或未解决冲突（`BLOCKED` 并带操作类型）以及不存在的引用（`NOT_FOUND`）。它执行 `git merge --no-edit <ref>`：成功时返回 `HEAD` 是否未变化（`alreadyUpToDate`）；失败时若索引存在未合并路径则以 `conflicts` 返回，供调用方打开冲突对话框，否则抛出带 Git 信息的 `FAILED`（例如本地更改会被覆盖）。
- `isValidBranchName(name)` 对应 Git 分支引用格式规则（不得包含空白/控制字符与 `~^:?*[\`，不得包含 `..`、`//`、`@{`，不得以 `-` 开头、以 `/` 开头或结尾、以 `.` 结尾，路径分量不得以 `.` 开头或以 `.lock` 结尾，且不能是 `HEAD` 或 `@`），用于输入时即时校验。`createBranch(root, name)` 通过 `git check-ref-format --branch` 再次校验名称，拒绝进行中的操作或冲突（`BLOCKED` 并带操作类型）与已存在的本地分支（`EXISTS`），随后执行 `git switch --create <name>` 并返回 `{ branch }`；失败时抛出带 `INVALID`、`EXISTS`、`BLOCKED` 或 `FAILED` 错误码的 `BranchCreateError`。

## 4. 扩展宿主（`src/host/`）

### 4.1 `RepoManager`

- 从工作区文件夹以及当前/可见编辑器发现仓库（`git rev-parse --show-toplevel`）。
- 监听每个仓库的 git 目录（`fs.watch` 监听 `index`、`HEAD`、`MERGE_HEAD`、`MERGE_MSG`、`CHERRY_PICK_HEAD`、`REVERT_HEAD`、`REBASE_HEAD`、`rebase-merge`、`rebase-apply` 等），200ms 防抖。刷新通过 Promise 链串行化。
- 每次刷新构建 `RepoSnapshot`：
  - 根据当前冲突/操作裁剪进度跟踪器；
  - 分析每个未解决冲突（加载输入、构建块、统计总/硬/简单冲突数、二进制标记、两侧状态，以及由已保存选择计算的部分进度）；
  - 从跟踪器加入已解决条目；
  - 计算 `canResolveAllSimple` 与 `canFinish`；
  - 通过 `readWorktreeStatus(root)` 与 `inspectRepo` 并行构建包含 `worktree: WorktreeStatus` 的快照。
- 公开操作（`resolveWholeFile`、`resolveAllSimple`、`applyTextResult`、`applyBinaryResult`、`savePartial`、`revertResolution`、`buildMergeInit`、`finish`、`abort`）始终先重新检查最新 Git 状态再修改，然后更新跟踪器并刷新。

### 4.2 `TrackerStore`

在 `workspaceState` 中按仓库存储：

- 仓库操作类型；
- 每个文件：原始第 1/2/3 阶段（用于还原）、总/已解决冲突数、`resolved`、解决类型、可选的 `SavedMergeState` 与部分进度计数。

裁剪规则：

- 合并/变基/拣选/还原/am 已结束时，删除该仓库的跟踪记录；
- 通用解决（stash pop）会保留到用户完成或中止；
- 再次冲突的已解决条目会被丢弃；
- 已不再处于未合并状态的部分条目（被外部暂存）会升级为已解决。

### 4.3 `AppController`

负责协调界面与行为：

- 拥有面板、树视图提供器、树视图与状态栏项。
- 监听 `RepoManager` 变更并更新上下文键（`gitRebased.hasConflicts`、`gitRebased.hasOperation`）、树视图、状态栏以及已打开的冲突对话框。
- **自动弹出**：存在未解决冲突的仓库在启用 `gitRebased.autoOpenConflicts` 时会自动打开冲突对话框，除非用户已关闭该确切冲突签名。用户关闭对话框后，扩展自身的操作（`action`/`config`）造成状态变化时会同步更新已关闭签名，因此从树视图或合并窗口解决文件不会让已关闭的对话框重新弹出；外部冲突会产生新签名并再次弹出。关闭自动弹出时，每个签名只显示一次带“解决冲突”操作的信息通知。
- **合并窗口流程**：点击**应用更改**后面板关闭，控制器打开下一个未解决文件；若已没有未解决文件则重新打开冲突对话框。点击**保存并关闭**后打开冲突对话框以展示剩余文件/进度。**接受并完成**成功时会关闭对话框和合并窗口；若继续的变基产生新冲突，则保持对话框打开并显示警告。
- **与剪贴板比较**把剪贴板和当前结果行写入临时文件，并在合并窗口旁打开 VS Code 内置差异编辑器。
- 配置变更会更新运行时语言（`vscode.env.language` + `gitRebased.language`），并向所有 Webview 推送 `locale` 消息而无需重载；面板标题、树视图、Git 侧边栏与状态栏也会同步更新。
- `extension.ts` 注册的命令委托给控制器方法；树节点命令接收 `ConflictTreeNode` 参数。

### 4.4 面板

`ConflictsPanels` 与 `MergePanels` 创建带 `retainContextWhenHidden` 的 Webview 面板，使用通过 `asWebviewUri` 引用构建产物并带 nonce 的 CSP HTML 外壳。每个面板管理器把 Webview 消息转换为控制器/管理器操作与本地化通知。`MergePanels` 还处理 `blame` 请求并返回 `blameResult` 消息。

### 4.5 Git 侧边栏（`GitViewProvider` 与控制器）

- `GitViewProvider` 为 `gitRebased.gitView` 实现 `WebviewViewProvider`（CSP HTML 外壳、`retainContextWhenHidden`）。该视图通过 `contributes.views.gitRebased` 贡献，因此完整提交工具窗口位于扩展自己的 **Git Rebased** 活动栏容器中，与冲突和远程仓库视图并列；原生快捷按钮则单独贡献到 VS Code 内置源代码管理视图与主界面。收到 `ready` 后发送带语言与 `buildGitViewState()` 结果的 `init`；快照变化推送 `update`，语言变化推送 `locale`；在 Webview 就绪前 `GitViewProvider.update()` 为空操作。`focusComposer()` 发送 `{ type: 'focusComposer' }`（未就绪时先挂起，并在 `init` 之后立即发送），使原生“提交”快捷操作直接聚焦提交消息框。
- **Git 视图标题栏按钮**：Git 视图标题栏保留 `gitRebased.refresh`、`gitRebased.remotes.manage`（Git 远程仓库对话框）、`gitRebased.showConflicts`（冲突对话框）与 `gitRebased.merge`（合并分支...）。History 与 Branches 仍可通过活动栏视图、分支徽标 / 设置菜单与命令面板访问。`commandMergeBranch()` 刷新快照，拒绝分离 HEAD、进行中的操作与未解决冲突（冲突时提供“解决冲突”入口），通过 `readBranches` 读取本地 / 远程分支并弹出要合并到当前分支的分支快速选择。`performMerge(root, ref, branchLabel)` 调用 `mergeBranch`，刷新所有视图；结果带冲突路径时打开冲突对话框，否则报告成功或已是最新；`BranchMergeError` 将 `BLOCKED`、`DETACHED`、`NOT_FOUND` 与 `FAILED` 映射为本地化通知。
- **原生快捷操作**：`gitRebased.quick.fetch`、`quick.pull`、`quick.push` 与 `quick.commit` 在 `extension.ts` 中注册并贡献到 `scm/title`（`navigation@10`–`13`）、`scm/repository` 与 `editor/title`（`navigation@10`–`13`），显示条件为 `scmProvider == git` / `gitRebased.hasRepos` 以及 `gitRebased.showScmActions` / `showEditorActions` 配置上下文键。`AppController.runQuickRemote()` 解析目标仓库（来自 SCM 菜单的显式 `root`/`rootUri`/`repository.rootUri` 参数，需要时通过 `fs.realpath` 解析，否则使用 `activeGitViewSnapshot()`），用 `quickBusy` 字段（同步到 `gitRebased.quickBusy` 上下文键）防止快捷操作并发，调用 `gitViewFetch` / `gitViewPull` / `gitViewPush`，并通过 VS Code 通知报告结果（`error` → 错误消息，`warning` → 警告消息，`successMessage` → 信息消息）。`commandQuickCommit()` 固定并聚焦该仓库的视图（`gitRebased.gitView.focus`，失败回退到 `workbench.view.extension.gitRebased`），并调用 `gitViewProvider.focusComposer()`。
- **状态栏快捷按钮**：分支组件旁有四个 `StatusBarItem`（`$(repo-fetch)`、`$(repo-pull)`、`$(repo-push)`、`$(git-commit)`，右对齐优先级 91–94；没有仓库或 `gitRebased.showStatusBarActions` 为 `false` 时隐藏），调用相同的快捷命令；快捷远程操作执行期间其图标显示 `$(sync~spin)`。`showStatusBarActions` 与 `showStatusBarWidget`（控制分支组件和冲突计数）默认都为 `false`，用户不主动开启时扩展不会占用状态栏。
- `AppController.buildGitViewState()` 返回排序后的仓库列表、当前仓库（多仓库工作区可通过 `selectGitViewRepo()` 固定）以及 `gitRebased.pullStrategy`。当前仓库包含分支/跟踪信息、当前操作（`OperationInfo`）、带 `absolutePath`/`name`/`directory`/`status`/`staged`/`hasUnstaged` 的 `files`、`conflictCount`、`hasRemotes`、`lastCommit` 以及最近提交消息（按仓库保存在 `workspaceState` 的 `gitRebased.recentMessages.v1` 中，最新在前，并用最近一次提交消息作为初始项）。
- 请求/响应协议：操作携带客户端生成的 `requestId`，并收到包含 `{ ok, canceled?, error?, warning?, successMessage?, clearDraft?, state }` 的 `operationResult`。获取、拉取、推送、继续以及提交（含提交并推送）通过 `controller.gitViewFetch`、`gitViewPull`、`gitViewPush`、`gitViewContinue` 与 `gitViewCommit` 执行；控制器负责本地化 `OperationError` 错误码与 Git 失败信息。拉取后若产生冲突，控制器会在刷新后返回本地化的 `pullConflicts` 错误，使 Webview 同时显示新状态（冲突横幅/文件）与提示。`gitViewCommit` 不改动地传递所选路径给 `commitChanges`（它会重新读取工作区，因此上次刷新后的修改也会被包含），并在成功后把消息记录到历史。操作进行中（`forceAll`）会提交所有可提交文件。
- 非 RPC 消息：`refresh`、`selectRepo`、`rollback`（通过 `vscode.window.showWarningMessage` 模态确认，然后执行 `rollbackPaths` 并刷新）、`abortOperation`（委托给已有的确认中止流程）、`continueOperation`、`showDiff`（把 `HEAD:<path>` 与工作区文件写入临时文件，以预览模式打开 `vscode.diff`）、`openFile`、`resolveFile`（打开合并修订窗口）、`resolveConflicts`（打开冲突对话框）与 `manageRemotes`（打开 Git 远程仓库对话框）。
- 除 `.git` 目录监听外，新增的 `**/*` 文件监听会以 400ms 防抖调用 `manager.refresh('watch')`（忽略 `.git` 路径）；活动编辑器变化和配置变化也会刷新组件与提供器。右对齐的状态栏项（`gitRebased.openGitView`，优先级 90）显示 `$(git-branch) <分支>` 及待推送/待拉取数量，没有仓库时隐藏；仅在 `gitRebased.showStatusBarWidget` 开启时显示（默认 `false`）。

### 4.6 案例：为内置 Git 扩展附加快捷操作

扩展将完整的提交工具窗口保留在自己的侧边栏（`contributes.views.gitRebased`）中，而一键获取 / 拉取 / 推送 / 提交操作完全通过贡献点与命令附加到 VS Code 内置 Git 界面（`vscode.git`）上——不修改内置扩展、也不依赖其 API。这是后续“向已有插件追加功能”的参考模式。

**内置 Git 扩展的贡献内容。** `vscode.git` 注册 id 为 `git` 的 SCM 提供者并填充 `scm/title`：`git.commit` 与 `git.refresh` 位于内联的 `navigation` 组，而拉取 / 推送 / 获取位于 `1_header` 溢出组。当前活动的提供者通过上下文键 `scmProvider` 暴露给所有扩展（`scmProvider == git`）。

**我们的追加内容（最小清单示例）。**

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

获取、推送与提交以相同方式贡献，分别使用 `navigation@10`、`@12`、`@13` 与分组 `1_gitRebased@1`、`@3`、`@4`。`navigation@N` 会以内联图标形式显示在内置按钮之后；其他分组进入溢出菜单 `...`。`when` 条件使用内置的 `scmProvider` 上下文键，以及由 `AppController.updateContextKeys` 设置的 `gitRebased.hasRepos`、`gitRebased.quickBusy` 和由配置派生的 `config.gitRebased.showScmActions` / `showEditorActions`。

**宿主侧实现。**

- `extension.ts` 注册四个命令，并转发可选参数（来自 `scm/repository` 的内置仓库对象）。
- `AppController.runQuickRemote(kind, arg)` 从 `arg` 解析仓库根路径（`string`、`{ root }`、`{ rootUri: { fsPath } }` 或 `{ repository: { rootUri: { fsPath } } }`，通过 `fs.realpath` 规范化，失败时回退到 `activeGitViewSnapshot()`）；用 `quickBusy` 拒绝并发调用并同步到 `gitRebased.quickBusy` 上下文键；调用与 Webview 相同的 `gitViewFetch` / `gitViewPull` / `gitViewPush`（包含进度通知与刷新）；把 `error` / `warning` / `successMessage` 作为 VS Code 消息提示；在 `finally` 中清除忙碌状态。
- `commandQuickCommit(arg)` 解析并通过 `selectGitViewRepo` 固定仓库，聚焦视图（`gitRebased.gitView.focus`，失败回退 `workbench.view.extension.gitRebased`）并调用 `GitViewProvider.focusComposer()`；后者在 Webview 未就绪时挂起 `{ type: 'focusComposer' }`（就绪后紧跟在 `init` 之后发送），否则立即发送。
- 状态栏按钮是构造函数中创建的四个 `StatusBarItem`（右对齐优先级 91–94，命令 `gitRebased.quick.*`）；`updateGitWidget()` 根据设置显示 / 隐藏，并把正在执行的操作图标切换为 `$(sync~spin)`。

**再附加一个快捷操作的步骤清单：**

1. 实现或复用核心操作，并在控制器暴露返回 `GitOperationOutcome` 的方法。
2. 在 `package.json` 与 NLS 中声明命令、图标以及 `enablement: "gitRebased.hasRepos && !gitRebased.quickBusy"`。
3. 在 `scm/title`（`navigation@N`）、`scm/repository`（`1_gitRebased@N`）以及可选的 `editor/title`（`navigation@N`）中添加带相同 `when` 表达式的菜单项。
4. 在 `extension.ts` 注册命令并在 `AppController` 中实现处理函数（复用 `runQuickRemote` 的防并发与结果通知）。
5. 如需状态栏按钮，在构造函数中创建 `StatusBarItem`，随控制器一起释放，并在 `updateGitWidget()` 中更新文本 / 提示 / 可见性。
6. 在 `test/integration/suite.cjs` 中补充清单条目与命令往返测试。

### 4.7 远程仓库面板、树视图与控制器

- `RepoManager.buildRemotesState()` 为对话框与树视图返回排序后的仓库与远程仓库（`origin` 最前）。远程仓库操作总是通过 `git` 修改后调用 `refresh('action')`：`addRemote(root, name, url, fetch)` 执行 `remote add` 并按需 `fetch`；`editRemote` 在名称变化时 `rename`、URL 变化时 `set-url`（`set-url` 失败会回滚重命名），之后按需 `fetch`；`removeRemote` 与 `fetchRemote` 封装对应命令。可选获取失败不会撤销远程仓库修改：操作以 `{ warning }` 返回，对话框通过 `remotes.toast.savedFetchFailed` 提示。`checkRemoteUrl` 只执行 `ls-remote` 检查，不改动快照。
- `RemotesPanel` 是承载 **Git 远程仓库**对话框的单例 Webview 面板（`retainContextWhenHidden`、CSP 外壳）。消息处理器把 `checkUrl`、`addRemote`、`updateRemote`、`removeRemote` 与 `fetchRemote` 转为控制器调用，并回复 `urlCheckResult` / `operationResult`（后者附带刷新后的 `RemotesState`）。`open(startAction?)` 会在 Webview 发送 `ready` 之前暂存待执行的 `startAction`，因此 *添加远程仓库...*、*编辑远程仓库...* 等命令可以直接打开对话框并显示“定义远程仓库”弹窗。`update()` 在快照变化时推送新状态；`updateLocale()` 更新面板标题并转发语言。
- `RemotesTreeProvider` 为 `gitRebased.remotesView` 侧边栏视图提供数据：排序后的仓库节点（展开）→ 远程仓库节点（名称、URL 描述、工具提示中的推送 URL），或一个“未配置”提示节点（点击打开添加弹窗）。行内操作调用 *添加远程仓库*、*获取远程仓库*、*编辑远程仓库* 与 *移除远程仓库*；右键菜单还提供 *复制远程仓库 URL*。单击远程仓库会打开编辑对话框。
- `AppController` 注册远程仓库命令：`gitRebased.remotes.manage`、`gitRebased.remotes.add`（树节点/根路径参数；命令面板在多仓库时弹出快速选择）以及隐藏的树命令 `remotes.tree.edit`、`remotes.tree.remove`（VS Code 原生模态确认）、`remotes.tree.fetch`（进度通知）与 `remotes.tree.copyUrl`。它还设置 `gitRebased.hasRepos` 上下文键（用于远程仓库欢迎视图），并在每次快照变化与语言切换时刷新远程仓库面板/树。git 目录监听包含 `config`、`refs`、`packed-refs` 与 `FETCH_HEAD`，因此终端中的远程仓库修改会自动同步。

### 4.8 项目切换（`recentProjectsStore.ts`、`core/recentProjects.ts` 与控制器的快速选择）

VS Code 没有向扩展开放标题栏下拉菜单 API，因此项目切换做成了主窗口中的原生快速选择菜单，而不是侧边栏视图。命令 `gitRebased.projects.switch` 贡献到 `editor/title`（`navigation@9`，受 `config.gitRebased.showProjectSwitcher` 控制），同时出现在命令面板中供用户绑定快捷键。`gitRebased.projects.useTitleBar` 会把 `workbench.editor.editorActionsLocation` 设为 `titleBar`，将编辑器标题栏操作（包括项目切换按钮）移到窗口顶栏；顶栏左上角本身没有稳定的扩展 API。

- `src/core/recentProjects.ts` 提供纯列表辅助函数：`normalizeRecentProjects` 校验存储的 JSON（支持 `{ projects }` 或数组），丢弃空条目，按 URI 去重并保留最新的 `lastOpened`，按时间倒序排序并限制为 `RECENT_PROJECTS_LIMIT`（10）条；`addRecentProject` 把条目移到最前并更新时间戳；`removeRecentProject` 删除指定 URI。
- `src/host/sharedStorage.ts` 从 `context.globalStorageUri` 推导出 `<User>/.git-rebased`（去掉 `/profiles/<id>` 或 `/globalStorage` 段），使同一 VS Code 安装下的各配置档案共享数据；路径结构异常时回退到系统临时目录。宿主中的 `RecentProjectsStore` 以原子方式读写 `<User>/.git-rebased/recent-projects.json`（临时文件 + 重命名），首次读取时会迁移旧的按配置档案保存的 `globalStorage` 文件。`currentWorkspaceProject()` 把当前窗口映射为最近项目条目：非 untitled 的 `workspaceFile` 记为 `kind: 'workspace'`，单个工作区文件夹记为 `kind: 'folder'`；空窗口和没有工作区文件的多根窗口会被跳过。`AppController.initialize()` 与工作区文件夹变化时会调用 `recordCurrentProject()`。
- `OpenWindowsRegistry`（`src/host/openWindows.ts`）在每个窗口的 `<User>/.git-rebased/open-windows/<id>.json` 中保存存在记录（同一安装下的各配置档案共享）（`id`、`pid`、工作区 `name`/`uri`/`kind`、`startedAt`、`updatedAt`、`lastActiveAt`）。每个窗口在激活、工作区变化和窗口获得焦点时原子写入，每 5 秒发送心跳，销毁时删除自己的文件；`list()` 过滤过期条目（超过 20 秒或进程已不存在）并按 `lastActiveAt` 排序。`focusOpenWindow()` 切换到其他窗口时调用 `vscode.openFolder(uri, { forceNewWindow: true })`，VS Code 检测到该文件夹 / 工作区已打开时会直接聚焦现有窗口而不是打开重复窗口；没有工作区 URI 的窗口回退到 `workbench.action.switchWindow`。
- `AppController.listRecentProjects()` 通过 VS Code 内部命令 `_workbench.getRecentlyOpened`（try/catch 保护，返回带 `$mid` URI 组件的 `{ workspaces, files }`）读取与 Welcome 页面 Recent 一致的最近工作区，将 `folderUri` / `workspace.configPath` 映射为 `RecentProject`，再补充 `RecentProjectsStore` 中尚未出现的条目。`commandProjectsSwitch()` 会过滤已打开窗口的 URI 并截取为 `RECENT_PROJECTS_LIMIT`（10）条。
- `AppController.commandProjectsSwitch()` 用 `createQuickPick()` 构建只包含两个分区的菜单：最上方的**已打开的窗口**（全部活动窗口，当前窗口使用 `folder-active` 图标和“当前”描述）和**最近项目**（最多 10 条，排除已列在打开窗口中的项目；两个列表都为空时才显示提示项）。最近项目行带有两个行内 `QuickInputButton`：在当前窗口打开和从历史中移除。回车会聚焦所选打开窗口或在新窗口打开所选最近项目；`onDidTriggerItemButton` 处理行内按钮；`onDidHide` 处理取消。
- `openProject` 先更新 `lastOpened` 让条目立即移到最前，新窗口使用 `vscode.openFolder(uri, { forceNewWindow: true })`，当前窗口使用 `{ forceReuseWindow: true }`。由于 VS Code 没有提供枚举窗口的 API，“切换窗口...”使用 VS Code 自带的窗口选择器，而不是在菜单中列出窗口。

### 4.9 Git 历史视图（`HistoryViewProvider`、`HistoryReviewPanels`、`core/history.ts`）

- `src/core/history.ts` 使用 `git log -z --decorate=short --format=... --max-count=<limit+1>` 读取提交列表（从 HEAD 出发，最新在前），由纯函数 `parseGitLog` 解析 NUL 分隔字段（`%H`、`%h`、`%P`、`%an`、`%aI`、`%D`、`%s`、`%B`）。`parseCoAuthors(message)` 从 `Co-authored-by:` 尾注行提取显示名（忽略主题行、去掉 `<email>`、去重，尾注键不区分大小写），`parseGitLog` 在排除主作者后以可选字段 `coAuthors` 暴露。`readHistoryLog(root, limit)` 返回 `{ commits, hasMore }`；尚无提交或无法读取的仓库返回空列表。
- 合并提交处理过的文件来自 `readMergeCommitFiles(root, hash)`：组合差异（`git diff-tree --cc -r --name-only --no-commit-id -z <merge>`）与自 `git merge-base <parent1> <parent2>` 以来两侧都修改过的文件取并集，因此完全采用某一侧解决的冲突和手动合并修改都会被包含。状态取自合并结果相对第一父提交的差异（`--no-renames`）；与第一父提交完全相同的文件默认为 `modified`。非合并提交返回空列表。
- 普通提交的文件来自 `readCommitChangedFiles(root, hash)`：执行 `git diff-tree -r --name-status --no-commit-id -z --find-renames <parent> <hash>`（根提交使用 `--root`），并将重命名解析为 `oldPath`。`AppController.loadHistoryCommitFiles` 将合并提交交给 `readMergeCommitFiles`，其余提交交给 `readCommitChangedFiles`。`openHistoryCommitDiff` 为父提交与提交侧构造 `git:` 对象 URI（某一侧不存在时使用空临时文件，如新增、删除或根提交文件），并通过 `vscode.diff` 打开系统两栏差异。
- `loadMergeReviewInputs(root, commit, path)` 分别从第一父提交、第二父提交和合并提交加载文件（`ls-tree -z` + `cat-file blob`），解码 UTF-8 行并检测含 NUL 字节的二进制文件。`RepoManager.buildHistoryMergeReviewInit` 将其组装为 `MergeInitState`，设置 `mode: 'review'` 与 `review: { commit, shortHash, subject, parents }`；`baseText` 保存历史合并结果，`leftText` 为第一父提交，`rightText` 为第二父提交。
- `HistoryViewProvider` 是 Git Rebased 容器中的 Webview 视图（`gitRebased.historyView`）。它发送 `init`/`update`/`locale`/`scrollToTop`，处理 `refresh`、`selectRepo`（与 Git 视图共用固定仓库）、`loadMore`（每页 50 条，上限 1000）、按需 `loadCommitFiles`（Webview 按提交缓存结果）、`copyText`（通过 `vscode.env.clipboard.writeText` 写入哈希或提交信息，并发送本地化的成功或失败通知）、`openMergeReview` 与 `openCommitDiff`。状态重建使用序号防并发，带防抖并在视图隐藏时跳过；视图可见性变化、快照变化与活动编辑器变化会触发更新。`HistoryViewProvider.scrollToTop()` 在 Webview 就绪时立即发送 `scrollToTop`，否则排队到收到 `ready` 后发送；`gitRebased.history.scrollToTop`（历史记录视图标题栏中刷新按钮旁、带顶部横线的回到顶部专用 SVG 图标）聚焦视图并调用它。
- `HistoryReviewPanels` 为每个 `(repo, commit, file)` 打开一个复用 `merge` 产物的只读 Webview 面板，处理 `ready`、`close` 与 `locale`；`gitRebased.openHistoryView` 聚焦历史记录视图，`gitRebased.history.refresh` 刷新仓库并重新加载该视图。
- **原生历史差异桥接**：VS Code 内置源代码管理图形会把历史节点变更打开为普通差异 / 多差异编辑器，其 `git:` URI 的 query 携带 `{ path, ref }` JSON（内置 Git 扩展中的 `Ke`）。`parseNativeGitObjectUri` 只接受提交哈希形式的 ref；`AppController.activeNativeMergeTargets()` 在标签页/编辑器变化时检查当前标签页输入（`TabInputTextDiff` 或按结构识别的多差异 `textDiffs` 列表），通过 `snapshotForFile` 解析仓库，并用带缓存的 `readCommitSummary` 验证修改侧 ref 是合并提交且其父提交包含原始侧 ref。结果驱动 `gitRebased.nativeMergeReviewAvailable` 上下文键与 `gitRebased.history.reviewNativeMerge`（在可用时贡献到 `editor/title`），直接打开被查看文件的只读三栏查看，多文件差异时弹出快速选择。历史节点右键菜单本身仍属于 proposed API（`scm/historyItem/context`），因此采用这个稳定的编辑器标题栏入口。

### 4.10 分支视图（`BranchesViewProvider` 与控制器）

- `BranchesViewProvider` 是 Git Rebased 活动栏侧边栏中的 Webview 视图（`gitRebased.branchesView`），与 Git、历史记录视图并列。命令 `gitRebased.branches.manage` 聚焦该视图（从 Git 侧边栏分支徽标 / 设置菜单打开时还会固定对应仓库）；`gitRebased.branches.create` 刷新快照并弹出输入框，从当前 HEAD 创建新分支（`validateInput` 拒绝空名称、无效名称与已存在的本地分支），再调用 `performCreateBranch(root, name)`；`gitRebased.branches.filter` 聚焦该视图并发送 `focusFilter`（在 Webview 发送 `ready` 之前会排队等待），用于显示并聚焦搜索输入框；`gitRebased.branches.refresh` 刷新仓库并重新加载该视图。`AppController.buildBranchesState()` 将共享固定仓库（`activeGitViewSnapshot`）与 `readBranches`、快照操作状态及仓库列表组合。
- 提供器发送 `init`/`update`/`locale`/`focusFilter`，在快照变化时防抖重建状态，视图隐藏时跳过更新、重新可见时刷新，并支持 `refresh`、`selectRepo`（与 Git / 历史记录视图共享）、`checkout`（返回带结果与最新状态的 `checkoutResult`）与 `resolveConflicts`（打开冲突对话框）。检出结果携带目标与策略，使抽屉页能够显示冲突提示、出错后重试，或在成功后关闭提示并显示 Toast。
- 由于 VS Code 的 Webview 视图只在显示时解析，从分支徽标、设置菜单或命令面板聚焦视图时会按需初始化；抽屉常驻左侧边栏，不再打开独立的编辑器标签页。清单贡献包括 `gitRebased.branchesView` 视图、命令面板中的 `gitRebased.branches.manage`（也可从 Git 侧边栏分支徽标和设置菜单触发），以及分支视图标题栏中的 `gitRebased.branches.create`（加号图标，位于搜索图标左侧）、`gitRebased.branches.filter`（搜索图标）与 `gitRebased.branches.refresh`。

## 5. Webview（`src/webview/`）

### 5.1 冲突对话框（`conflicts.ts`）

- 状态：语言/翻译器、`ConflictsState`、本地视图选项（通过 `vscode.getState()` 持久化）、当前选择、可见行顺序。
- 渲染窗口标题、操作摘要（分支名加粗的富文本模板）、操作栏（解决所有简单冲突、眼睛视图选项菜单）、表格（表头、可折叠的未解决/已解决分区、带悬停/选中接受/还原按钮与进度徽标的文件行）、空状态/完成状态以及底部按钮（关闭、接受并完成、手动解决）。
- 行交互会发送 `acceptSide`、`revertResolution`、`resolveManually`、`openFile`；右键菜单通过共享的弹出层/菜单辅助函数构建。

### 5.2 合并修订窗口（`merge.ts`）

- 稳定的外壳：标题栏、工具栏、列标题（含显示详细信息）、三窗格网格与底部栏。`renderAll()` 只重建行单元格与动态按钮状态。
- 布局：`.merge-work` 为三列网格（`1fr 1.25fr 1fr` → 左窗格、中间滚动区、右窗格）。中间滚动区内部是 flex 行：粘性左行号槽（按钮 + 左侧行号 + 结果行号）、可编辑结果列、粘性右行号槽（右侧行号 + 按钮）。这样水平滚动时行号槽固定，而所有行一起垂直滚动。
- 滚动：中间滚动容器是主控；开启同步时其 `scroll` 事件把 `scrollTop`/`scrollLeft` 同步到两侧窗格，且两侧的滚轮事件会转发给它。关闭同步时两侧显示原生滚动条并停止转发。
- 行：由 `doc.buildRows()` 按单元分组，并与 `doc.getVisibleEntries()` 的折叠占位行交错组成。每个可编辑结果行是一个块级 `contenteditable` 单元格，带有 `data-unit-index` / `data-line-index`；空行为 `contenteditable="false"`。
- 编辑：
  - 原生输入与输入法组合输入留在单元格内；`beforeinput`/`input`/`composition*` 处理器把 `cell.textContent` 同步到 `doc.setLineText`，并更新高亮与按钮而不重建 DOM。
  - 跨多个单元格选区的原生输入会在 `beforeinput` 中拦截，改由 `doc.replaceRange` 处理。
  - `Enter`、`Tab`、`Shift+Tab`、`Backspace`、`Delete`、复制、剪切与粘贴都被显式处理，通过 `doc` 操作与 `renderAll` 完成，并根据 `{unitIndex, lineIndex, col}` 恢复 DOM 选区。
  - 撤销/重做快照由 `doc.serialize()` 与当前 DOM 选区组成。连续输入以 700ms 窗口合并；输入法开始与结构性/选择操作各自压入快照。恢复快照时会重新验证文档，并在光标目标被折叠时自动展开对应区间。
- 按钮与高亮：`controlState`、`sideHighlightClass` 与 `resultHighlightClass` 根据块类型/选择/手动状态推导 CSS 类；同一组函数同时驱动初次渲染与输入后的增量更新。
- 弹出层：显示详细信息、Blame 结果、设置菜单与右键菜单都使用共享定位辅助函数。右键菜单覆盖接受/使用左侧或右侧、忽略、还原、与剪贴板比较、Git Blame、折叠与同步滚动。
- **只读查看模式**：当 `MergeInitState.mode` 为 `review` 时，`handleInit` 以 `reviewResultFromBase: true` 构建 `MergeDocument`（base 行为合并结果，左右为第一 / 第二父提交）；外壳隐藏应用、魔棒、接受、保存与应用按钮，跳过编辑监听器与行号槽控制按钮，列标题显示“第一父提交 / 合并结果 / 第二父提交”，父提交差异使用新增 / 修改高亮，结果中与两个父提交都不同的行使用 `hl-resolved`，底部提供发送 `{ type: 'close' }` 的关闭按钮。二进制文件用只读提示替代窗格。语言切换时重建查看外壳且不捕获选区。
- 二进制模式用选择卡片替换三窗格主体，同时保留标题与底部外壳。
- 语言切换会使用新语言的翻译器重建外壳，并保留文档、历史、已展开区间、二进制选择、滚动位置与选区。

### 5.3 Git 远程仓库对话框（`remotes.ts`）

- 单一 `RemotesApp` 状态机：语言/翻译器、规范化后的 `RemotesState`、选择（仓库分组行或远程仓库）、可选嵌套 `modal`（`define`、`confirmRemove` 或 `fetch`）以及待恢复焦点目标。`render()` 根据状态重建标题、工具栏、表格、底部栏与模态遮罩；文本输入值在每次 `input` 事件中同步到弹窗状态，宿主驱动的重绘会捕获/恢复焦点（元素 id + 文本选区）。
- 表格行由仓库与远程仓库构成：仓库按名称排序，远程仓库 `origin` 最前、其余按字母排序。多仓库工作区中每个仓库有加粗且可选的分组行，其远程仓库行缩进；单仓库直接显示远程仓库。选择状态决定工具栏**移除**/**编辑**按钮是否可用。键盘支持 `↑`/`↓` 移动、`Insert`（添加）、`Enter`/`F2`（编辑）、`Delete`（移除确认）与 `Esc`（取消弹窗，否则关闭对话框）。行右键菜单使用共享弹出层辅助函数构建。
- **定义远程仓库**弹窗：
  - 添加时若目标仓库没有 `origin` 则预填名称 `origin`，否则名称为空；预填了名称时初始焦点在 URL 字段，否则在名称字段。编辑时预填远程仓库名称与 URL。*获取远程仓库* 默认勾选（与 IntelliJ 的 `GitDefineRemoteDialog` 一致），标题下方显示仓库名称。
  - 客户端校验覆盖空名称、无效 Git 引用名称、重复名称（排除正在编辑的远程仓库原名）以及为空或以 `-` 开头的 URL。编辑字段会清除该字段错误与顶部错误横幅；出错时聚焦对应输入框。
  - 未做任何修改的编辑直接关闭，不发送任何 RPC（IntelliJ 的 `editRemote` 在名称与 URL 均未变化时会提前返回，不执行获取）。
  - 否则点击**确定**进入 `checking` 阶段并发送 `checkUrl`；宿主执行 `git ls-remote` 期间输入框与确定按钮禁用，URL 输入框内显示加载动画。成功后进入 `saving` 并发送 `addRemote`/`updateRemote`。失败时在 URL 下方显示原始 Git 错误，`checkFailedUrl` 记住被拒绝的 URL，并提示*再次单击“确定”以仍然使用此 URL*；对同一 URL 再次确定会跳过检查直接提交。
  - 与请求匹配的 `operationResult` 成功时关闭弹窗（选中保存后的远程仓库，显示成功 Toast 或获取失败警告），失败时显示本地化错误横幅并回到 `idle`。取消/Esc 可中止空闲或检查中的弹窗；过期请求 id 的迟到响应会被忽略。
- **移除远程仓库**确认弹窗显示远程仓库名称与 URL，默认聚焦“取消”，`removeRemote` 进行期间禁用按钮，宿主错误显示在弹窗内。**获取远程仓库**（来自行右键菜单）会打开带加载动画的阻塞进度弹窗；失败后转为带“关闭”按钮的错误状态。Toast 使用共享 `showToast` 辅助函数。
- 宿主 `startAction` 消息（`add` 带仓库根路径，`edit` 带仓库与远程仓库名称）会打开对应弹窗；`update` 与 `locale` 消息在保留选择、弹窗状态与输入焦点的情况下重绘。
- `focusComposer` 在 `#gv-message` 可用时将焦点（以及位于文本末尾的光标）移入其中，供原生**提交**快捷按钮使用；当输入框因待处理操作被禁用或没有打开的仓库时为空操作。

### 5.4 Git 侧边栏（`gitview.ts`）

- 单一的 `GitViewApp`：语言/翻译器、`GitViewState`、按仓库保存的草稿（`message`、`amend`、`unchecked` 集合、`selectedPath`、折叠标记、`collapsedDirs` 集合、修改上次提交备份）以及持久化的显示模式（`flat` 或 `tree`），均通过 `vscode.getState()` 保存；草稿在每次更新时根据当前仓库裁剪。另含待处理操作 `{ requestId, kind, repoRoot }`、请求计数与焦点恢复目标。
- `render()` 重建视图并恢复之前聚焦元素的 id 与选区。自上而下的布局：标题（仓库下拉或名称、分支徽标、上游、待推送/待拉取徽标、加载动画）、冲突横幅、操作横幅（本地化摘要、无剩余冲突时的**继续**、**中止**）、快捷操作栏（获取 / 拉取 / 推送 / 远程）、更改区域（工具栏 + 列表）与提交区（修改上次提交行、消息输入框、底部栏）。
- 更改区域支持两种显示模式，可通过工具栏切换：平铺列表（每个文件一行并附带目录后缀）与文件树。`src/core/changeTree.ts` 负责构建文件树（`buildChangeTree` 按 POSIX 路径嵌套、文件夹排在文件之前，`collectTreeFiles` 提供文件夹复选框所需的子文件集合）。文件树行通过 `--gv-depth` 自定义属性缩进；文件夹行可单独折叠，状态以 `<group>:<dir>` 为键保存在草稿的 `collapsedDirs` 中；已跟踪/未跟踪文件树的文件夹带三态复选框（冲突文件夹没有复选框）。**全部展开**会同时清除分组与文件夹的折叠状态。文件按**更改**中的**合并冲突**子分组（带解决链接）、已跟踪文件、**未跟踪的文件**分组展示，各组都使用当前显示模式。分组与文件夹复选框根据草稿的未勾选集合推导选中/半选状态；操作进行中会锁定选择（所有可提交文件勾选且复选框禁用）。单击文件行会选中文件并发送 `showDiff`（与内置 Git 视图默认的 `openDiffOnClick` 行为一致；双击中的第二次点击会被忽略，避免重复打开差异；单击文件夹行切换折叠；单击冲突行发送 `resolveFile`），复选框切换是否包含，右键菜单使用共享弹出层辅助函数（`显示差异`、`打开文件`、`还原更改...`；冲突行为 `手动解决...`、`解决冲突...`）。
- 仅当没有待处理请求、没有冲突、消息非空且（非修改上次提交时）至少勾选一个文件时提交按钮才可用；提示中会说明禁用原因。勾选**修改上次提交**会备份当前消息，若消息框为空则填入上一次提交消息；取消勾选时若消息仍等于上次提交消息则恢复备份。历史菜单会用 `recentMessages` 填充消息。
- 提交时发送 `{ type, requestId, ... }` 并记录 `kind` 用于忙碌提示；与待处理 id 匹配的 `operationResult` 会清除待处理状态、按需清除该仓库草稿（`clearDraft`）、按优先级显示 Toast（取消 → 无提示，error → 错误，warning → 警告，success → 成功）并渲染返回状态。id 不匹配的迟到结果仍会更新状态，但不会清除待处理状态。底部齿轮打开设置菜单（拉取策略勾选项发送 `setPullStrategy` 并做乐观本地更新、管理远程仓库、刷新，以及在适用时解决冲突）；标题下拉发送 `selectRepo`。
- 颜色与表面来自 `src/webview/styles/gitview.css`，基于 `base.css` 中的共享主题变量，兼容 VS Code 深色、浅色与高对比度主题。

### 5.5 Git 历史视图（`history.ts`）

- `HistoryApp` 保存宿主下发的 `HistoryState`、按提交的展开状态、已加载的合并文件列表、加载/错误集合、`loadMore` 进行中标记以及焦点/滚动恢复目标。`render()` 重建可选的头部行（仅在多仓库工作区显示仓库切换按钮，或在分离 HEAD 时显示紧凑的分离标记；单仓库工作区没有提交计数、当前分支徽标或头部行）、紧凑单行提交行（折叠箭头/合并图标、主题与右对齐的主要作者），以及展开后的提交详情和内联文件列表。提交行不再显示鼠标悬浮信息框，详情通过手动展开查看。展开后的 `.hist-details` 在原提交人位置显示短哈希，随后展示全部作者（包含 `Co-authored-by` 尾注中的共同作者）、日期、合并徽标与分支/标签标签；`hasMore` 为真时显示**加载更多**，`scrollToTop` 将 `#hist-list` 滚动位置重置为 0。
- 右击提交行的主题或展开详情中的短哈希会在光标处打开单项菜单（**复制提交信息** / **复制哈希值**），分别发送 `kind: 'message'` 与 `kind: 'hash'` 的 `copyText`，且不会展开提交行。
- 点击任意提交行切换展开状态并按需发送 `loadCommitFiles`；`commitFiles` 响应填充文件列表或显示带“重试”的内联错误。合并提交的文件发送 `openMergeReview`（只读三栏查看），普通提交更改的文件发送 `openCommitDiff`（系统原生两栏差异）。切换仓库发送 `selectRepo`，语言变化时重绘，空仓库/无仓库状态均已本地化。
- 颜色与表面来自 `src/webview/styles/history.css`，基于 `base.css` 中的共享主题变量。

### 5.6 分支抽屉页（`branches.ts`）

- `BranchesApp` 保存 `BranchesState`、筛选文本、筛选栏是否展开（`filterOpen`，默认隐藏，由标题栏搜索命令发送的 `focusFilter` 消息显示）、各分区折叠状态（**本地分支** / **远程分支**）、模态状态（`conflict` 或 `blocked`）、待处理检出请求（请求 id、目标、策略）以及保留筛选输入焦点的重绘逻辑。由于运行在较窄的侧边栏 Webview 视图中，布局为可选的头部行、可选的带清空 / 关闭图标按钮的筛选栏，以及单一滚动区域内上下堆叠的两个可折叠分区（视图标题栏提供标题、搜索图标与刷新图标，不再有独立窗口标题栏、关闭按钮或底部提示）。单仓库工作区省略头部行（当前分支已通过高亮行标记）；多仓库工作区仅显示仓库切换按钮；分离 HEAD 时额外显示紧凑的分离标记。Esc 会先清空非空筛选，再次按下关闭筛选栏。
- 分支行采用类似文件列表的紧凑单行布局（行高 26px、分区标题 28px）：本地分支行显示分支 / 当前勾选图标、名称、当前徽标、元数据中的上游名称与 `↑N` 领先 / `↓N` 落后或上游已删除提示（没有跟踪信息时改为提交主题），以及纯图标检出按钮（`arrow-right`，通过 `aria-label` / 提示说明操作）；远程分支行显示完整名称、匹配当前上游时的上游徽标、提交主题元数据与相同的图标检出按钮（已有同名本地分支时通过提示说明）。完整名称、跟踪信息与提交主题可通过行或文本元素提示查看。双击行同样触发检出。远程目标以 `kind: 'remote'` 携带远程名与分支名发送。
- 忙碌状态禁用所有检出按钮，并在被点击的行或弹窗中显示加载动画。`conflict` 结果在抽屉上方打开模态框列出将被覆盖的文件，提供**暂存并切换**（smart）、**丢弃并切换**（force，带不可撤销警告）与**取消**，错误内联显示并允许重试。`blocked` 结果打开模态框说明有操作进行中，提供**解决冲突...**（发送 `resolveConflicts`）与关闭。Toast 报告成功与暂存恢复警告；Esc 可取消可取消的模态框。颜色使用 `base.css` 共享主题变量，样式位于 `src/webview/styles/branches.css`。

## 6. 国际化

- `src/shared/i18n.ts` 保存完整的 `en` 与 `zh` 文案表（按英文键做类型约束）、`{placeholder}` 格式化函数以及 `.one/.other` 复数辅助函数，供宿主消息与 Webview 共用。
- 宿主机根据 `vscode.env.language` 与 `gitRebased.language` 设置解析语言，然后向 Webview 发送 `locale` 与结构化状态（状态中不放预翻译字符串，因此运行时切换语言只需重绘）。Toast/通知消息由宿主先行翻译。
- VS Code 清单字符串（命令、视图、配置、欢迎文本、显示名称、描述）通过 `package.nls.json` 与 `package.nls.zh-cn.json` 本地化。

## 7. 测试策略

1. **Vitest 单元测试** —— diff 辅助函数、合并引擎分类/决策、简单冲突字符合并、自动合并、文档编辑基础操作、折叠、序列化/恢复；文件树构建/嵌套/排序/收集（`test/changeTree.test.ts`）；历史日志解析、`Co-authored-by` 共同作者提取、合并提交处理文件识别、普通提交更改文件列表（含重命名/根提交）与查看内容加载（`test/history.test.ts`）；分支引用解析、检出冲突、智能 / 强制检出、操作进行中阻止切换、分支名称校验、分支创建与合并（`test/branches.test.ts`）；文本元数据；Git 输出解析；真实临时 Git 仓库上的合并/变基/拣选/还原/二进制/修改-删除流程；远程仓库配置解析/排序、名称校验、URL 检查，以及基于本地裸仓库的添加/重命名/修改 URL/移除/获取；Porcelain v2 状态解析、工作区状态读取、选择性/修改上次提交、推送与上游设置、拉取策略、获取全部与还原（`test/operations.test.ts`）。
2. **UI 冒烟测试**（`scripts/ui-smoke.mjs`，Git 视图用例位于 `test/ui/gitview-ui-tests.mjs`）—— 构建真实 Webview，在 Chrome 中通过 Playwright 与模拟的 VS Code API 加载，覆盖所有按钮、菜单、快捷键、编辑路径、语言切换与二进制模式，以及 Git 远程仓库对话框、定义远程仓库校验/URL 检查/重试流程、移除确认、获取弹窗、多仓库布局、键盘快捷键，Git 侧边栏（标题/跟踪、快捷操作、待处理状态、操作结果与 Toast、选择性提交、提交并推送、修改上次提交的预填/恢复、历史、草稿、文件选择、工具栏、右键菜单、分组复选框/半选、折叠、平铺/文件树显示模式切换及文件夹折叠与三态复选框和已保存状态恢复、冲突与操作横幅、设置菜单、仓库切换、空状态与运行时语言切换），以及 Git 历史视图与只读合并结果查看（提交列表与标签、懒加载提交文件与重试及加载更多、普通提交更改文件调用原生差异、合并处理文件打开三栏查看、仓库切换、语言、空/分离状态、只读三栏布局与二进制查看），以及分支侧边栏抽屉视图（可折叠的本地 / 远程列表与筛选、跟踪徽标、本地 / 远程直接检出、含智能 / 强制 / 取消 / 重试的冲突提示、阻止提示、仓库切换、语言、分离 HEAD / 空状态及 Git 侧边栏分支徽标）。
3. **扩展宿主集成测试**（`test/integration/`）—— 启动真实 VS Code 与冲突仓库，验证扩展激活、自动打开冲突对话框、命令执行、部分进度持久化、还原、暂存、完成合并/变基、中止、语言切换、二进制冲突，远程仓库流程（对话框 Webview 就绪、URL 检查、带获取的添加、重命名 + 修改 URL、通过侧边栏命令获取、移除与本地化对话框标题），针对本地裸仓库 origin 的 Git 侧边栏流程（Webview 就绪、状态构建、获取、拉取快进、选择性提交、修改上次提交、提交并推送、推送、拉取策略设置，以及拉取冲突的检测/阻止/中止），以及原生界面集成（`gitRebased` 侧边栏视图与 `scm/title`、`scm/repository`、`editor/title` 的清单贡献；`gitRebased.quick.fetch` / `push` / `pull` 往返；`gitRebased.quick.commit` 聚焦视图）以及 Git 历史流程（历史记录视图就绪、合并提交状态、处理文件列表、普通提交更改文件列表、查看初始化内容、查看面板就绪与关闭、普通提交的原生两栏差异，以及识别原生 `git:` 差异标签页为合并目标并打开三栏查看）和分支流程（分支侧边栏视图就绪、本地 / 远程分支列表、本地切换、远程跟踪检出、新建分支、脏工作区冲突检测与强制检出，以及合并快捷入口的正常 / 冲突处理）。

## 8. 向更多 JetBrains Git 功能扩展

上述分层使后续的 JetBrains 风格功能易于实现：

- 新的 Webview（例如日志/分支弹层、暂存管理器或多提交 Push 对话框）可以复用 `RepoManager`、共享协议模式（`requestId` + `operationResult`）、`common.ts` 与文案表；远程仓库对话框/树视图和 Git 侧边栏可作为后续 IDEA 风格工具窗口的模板；新的一键操作可沿用相同的命令 + `scm/title` / `editor/title` / `scm/repository` 菜单模式以及 `quickBusy` 防并发保护。
- 新的合并能力（例如词级内联差异、三方合并设置）可放入 `mergeEngine.ts` / `mergeDocument.ts`，并自动同时进入宿主与 Webview 打包产物。
- 冲突处理之外的 Git 操作应放入 `src/core/git.ts`，由 `RepoManager` 做薄封装并在控制器中注册命令。

# Git Rebased

[English](README.md) | [简体中文](README.zh-CN.md)

把 JetBrains IDE 的 Git 使用体验搬到 VS Code 的扩展：包括冲突文件列表、三栏合并编辑器、远程仓库管理、带提交工具窗口的 Git 侧边栏，以及用于快速打开最近项目和切换已打开窗口的项目切换菜单。常用的获取、拉取、推送、提交按钮也直接加在 VS Code 内置的源代码管理视图和编辑器标题栏上（状态栏上默认关闭，可按需开启）。

![合并修订窗口](docs/images/merge-dark-zh.png)

![Git 侧边栏](docs/images/gitview-dark-zh.png)

JetBrains 与 IntelliJ IDEA 是 JetBrains s.r.o. 的商标。本项目与 JetBrains 无关，所有图标均为本项目自行绘制。

## 功能

### 冲突对话框

合并、变基、拣选、还原、应用补丁或暂存弹出产生冲突时，冲突对话框会自动打开；也可以从活动栏、状态栏或命令面板打开。

对话框顶部显示当前操作（例如“正在将分支 `jb/updates` 合并到分支 `jb/feature`”），旁边是**解决所有简单冲突**按钮。未解决和已解决的文件分开展示。每个文件行包含文件名、目录、类似 `1/2` 的部分解决进度，以及“你的版本”和“对方版本”的**接受**按钮。右键菜单可以手动解决、采用某一侧、还原解决结果或打开文件。底部是**关闭**、**接受并完成**和**手动解决**。

已解决的文件会留在“已解决”区域，直到当前操作结束。在外部暂存的结果也会被自动识别；**还原冲突解决**会把文件恢复为未合并状态并写回 Git 冲突标记。

### 合并修订窗口

![冲突对话框](docs/images/conflicts-dark-zh.png)

打开冲突文件后进入三栏的合并修订窗口：

| 左侧 | 中间 | 右侧 |
| --- | --- | --- |
| 本地版本（你的版本），只读 | 可编辑的合并结果，带独立的操作槽 | 传入版本（对方版本），只读 |

三栏共享行高。较长的未更改片段可以折叠成 `N 行未更改` 占位行。冲突行的行号槽提供接受或忽略某一侧的按钮。简单冲突（例如两侧修改了同一行的不同部分）可以用魔法棒按钮自动解决。非冲突更改可以通过工具栏按左侧、右侧或全部应用。

中间结果区是自行实现的轻量编辑器，不是 Monaco。支持输入、选择、复制粘贴、撤销重做、输入法以及常用编辑按键。直接在冲突区域编辑会被视为手动解决。`F7` / `Shift+F7` 在更改之间跳转；macOS 上用 `Ctrl+Cmd+→` / `Ctrl+Cmd+←`（其他平台为 `Ctrl+Alt+→` / `Ctrl+Alt+←`）接受光标所在块的左侧或右侧。

**应用更改**会先检查所有冲突是否已解决，然后写入并暂存文件，关闭窗口并打开下一个未解决文件（没有则回到冲突对话框）。**保存并关闭**只写入工作区、不暂存，同时保存当前选择和手动编辑，文件仍留在冲突列表中并保留进度。二进制冲突会显示单独的选择卡片。**显示详细信息**可以查看两侧的修订信息，右键菜单还提供 Git Blame 和与剪贴板比较。

解决记录保存在工作区状态中，重新加载窗口后仍然有效。变基时，正在重放的本地分支显示在左侧，上游一侧显示在右侧。

同一套三栏布局也用于 Git 历史视图中的只读**合并结果查看**：左侧为第一父提交，中间为合并结果，右侧为第二父提交。

![合并结果查看](docs/images/merge-review-dark-zh.png)

### Git 侧边栏与提交工具窗口

活动栏中的 **Git Rebased** 容器包含四个视图：**Git**、**合并冲突**、**远程仓库**和**历史记录**。Git 视图中包含：

- 顶部显示仓库（多根工作区可切换）、分支（或 `分离的 HEAD`）、上游分支以及待推送 / 待拉取数量。
- **获取**、**拉取**、**推送**、**远程**四个一键按钮。拉取按 `gitRebased.pullStrategy` 执行（合并、变基或仅快进）；推送时如果当前分支没有上游，会自动把上游设为 `origin`（或第一个远程仓库）。按钮不可用时，提示中会说明原因。
- 冲突横幅带**解决**按钮；合并、变基等操作进行中会显示操作横幅，提供**继续**（没有剩余冲突时）和**中止**。
- 更改列表分为**更改**（包含**合并冲突**子分组）和**未跟踪的文件**。工具栏可在平铺列表与文件树之间切换显示模式；文件树中的文件夹可单独折叠，复选框支持半选状态。分组可以折叠，全选复选框支持半选状态。点击冲突文件进入合并修订窗口，双击普通文件查看差异。工具栏提供刷新、还原所选更改、显示差异、切换显示模式、全部展开和全部折叠；右键菜单有显示差异、打开文件、还原更改。
- 提交区有**修改上次提交**、提交消息历史、**提交**和**提交并推送...**。只提交勾选的文件，之前已暂存但未勾选的文件会先取消暂存。提交消息、修改状态、未勾选文件、选中项以及分组和文件夹折叠状态会按仓库保存为草稿，提交成功后清空；平铺 / 文件树显示模式也会在重新加载后保留。
- 齿轮菜单可以切换拉取策略，打开远程仓库、冲突对话框或刷新。

合并或变基进行中时，文件复选框会被禁用并包含所有可提交文件，这样完成操作时能一并提交已解决的结果。还原操作会恢复已跟踪文件、删除新增或未跟踪文件、拒绝冲突文件，并在执行前弹出确认。

### Git 历史与合并结果查看

**历史记录**视图列出当前分支可达的提交，显示分支 / 标签、作者、日期和合并标记。点击**加载更多**查看更早的提交，也可以通过标题栏下拉切换仓库。展开任意提交即可查看其文件。普通提交显示更改的文件（包含重命名；根提交显示全部新增文件），点击文件会调用 VS Code 原生的两栏差异查看。合并提交列出此次合并处理过的文件——合并结果同时不同于所有父提交的文件，以及自合并基点以来两侧都修改过的文件——点击文件会打开只读的三栏**合并结果查看**窗口：左侧为第一父提交，中间为合并结果，右侧为第二父提交。二进制合并文件会显示提示而不是文本窗格。历史记录视图标题栏有刷新按钮，Git 视图标题栏有历史按钮，也可以通过命令 **Git Rebased: 显示 Git 历史** 打开该视图。

在 VS Code 内置源代码管理图形的合并提交节点下打开文件（或查看该提交的更改）并显示原生差异编辑器时，编辑器标题栏会出现**以三栏查看合并结果**按钮。点击即可把该文件打开为只读三栏查看；如果是多文件差异编辑器，会先弹出快速选择让你挑选文件。历史节点自身的右键菜单属于 proposed API，稳定版 VS Code 不允许第三方扩展追加，因此改用这个编辑器标题栏入口。

![Git 历史与合并结果查看](docs/images/history-dark-zh.png)

### 原生 Git 界面上的快捷按钮

同样的获取、拉取、推送、提交操作也追加到了 VS Code 内置的 Git 界面上。扩展不修改也不替换内置 Git 扩展，只是通过普通的命令和菜单贡献项把按钮放到它旁边。

| 位置 | 贡献点 | 显示条件 | 按钮 | 关闭方式 |
| --- | --- | --- | --- | --- |
| 源代码管理标题栏（更改标题旁） | `scm/title` | 内置 Git 为当前 SCM 提供者、打开了仓库、`showScmActions` 开启 | 获取、拉取、推送、提交 | `gitRebased.showScmActions: false` |
| 源代码管理仓库右键菜单 | `scm/repository` | 内置 Git 提供者、打开了仓库 | 获取所有远程仓库、拉取、推送、提交... | — |
| 编辑器标题栏 | `editor/title` | 打开了仓库、`showEditorActions` 开启 | 获取、拉取、推送、提交 | `gitRebased.showEditorActions: false` |
| 状态栏分支组件旁 | `StatusBarItem` | 存在活动仓库、`showStatusBarActions` 开启 | 获取、拉取、推送、提交 | 默认关闭；需要时设置 `gitRebased.showStatusBarActions: true` |

源代码管理中的按钮使用内置的 `scmProvider == git` 条件，切换到其他 SCM 提供者时会隐藏。编辑器标题栏和状态栏按钮通过扩展自身的 Git 逻辑工作。

几个使用场景：

- 在源代码管理标题栏点击获取、拉取或推送。命令执行期间显示 VS Code 进度通知，结束后弹出信息通知给出结果，失败时弹出错误通知。
- 拉取产生冲突时会打开冲突对话框，错误通知会提示先解决冲突。解决后通过**接受并完成**或 Git 侧边栏的**继续**按钮结束操作。
- 点击编辑器标题栏或源代码管理标题栏中的提交按钮（状态栏快捷按钮开启时也可点击状态栏按钮）。Git 侧边栏会打开，光标定位到提交消息框末尾的现有草稿处。
- 开启状态栏快捷按钮后，点击时被点击的图标会旋转，其他快捷按钮暂时禁用；操作完成后分支和待推送 / 待拉取数量自动更新。
- 多根工作区中，可以在源代码管理的“存储库”视图里右键某个仓库执行操作，只作用于该仓库。
- 分离 HEAD、没有远程仓库或没有上游分支时会显示本地化错误提示，不会静默失败。
- 四个命令（`gitRebased.quick.fetch`、`gitRebased.quick.pull`、`gitRebased.quick.push`、`gitRebased.quick.commit`）都在命令面板中，也可以绑定自定义快捷键。

菜单贡献写法和实现细节见 [docs/ARCHITECTURE.zh-CN.md](docs/ARCHITECTURE.zh-CN.md#46-案例为内置-git-扩展附加快捷操作)。

### 项目切换菜单

VS Code 没有向扩展开放标题栏左上角的自定义下拉菜单 API（该区域保留给内置菜单、前进后退和命令中心），所以项目切换做成了主窗口顶部的原生快速选择菜单。可以从编辑器标题栏的项目按钮打开（默认显示，可用 `gitRebased.showProjectSwitcher` 关闭），也可以从命令面板的**切换项目...**命令打开并自行绑定快捷键。不会新增任何侧边栏或活动栏图标。

如果希望项目按钮直接位于窗口顶栏，可以启用 VS Code 自带的“将编辑器操作移到标题栏”：运行**视图：将编辑器操作移到标题栏**（设置 `"workbench.editor.editorActionsLocation": "titleBar"`），或执行 **Git Rebased: 将项目切换按钮移到标题栏** 命令。之后按钮会出现在顶栏右侧、与 VS Code 自身的编辑器操作并列；如果只想保留项目按钮，可设置 `gitRebased.showEditorActions: false`。

- **已打开的窗口**（位于菜单最上方）：列出所有正在运行本扩展的 VS Code 窗口（同一 VS Code 安装下的各个配置档案共享），当前窗口会标记为“当前”。选择其他窗口会直接切换到该窗口。
- **最近项目**：优先读取 VS Code 自身的最近打开列表（与 Welcome 页面的 Recent 部分一致），再补充本扩展记录的历史。历史副本同时保存在 `<User>/.git-rebased` 中，在同一 VS Code 安装下的各窗口与配置档案间共享；最多展示 10 条，并隐藏已在“已打开的窗口”中列出的项目。回车在新窗口打开；每行还有行内按钮，可在当前窗口打开或从列表中移除。

### 远程仓库

![Git 远程仓库对话框](docs/images/remotes-dark-zh.png)

远程仓库视图按仓库列出所有远程仓库，`origin` 排在最前。可以在视图中添加、获取、编辑、移除远程仓库，或在右键菜单中复制 URL。

Git 远程仓库对话框提供“名称 / URL”两列表格和添加、移除、编辑按钮。定义远程仓库弹窗会校验名称和 URL，保存前用 `git ls-remote` 检查 URL 是否可访问；仓库没有 `origin` 时会预填 `origin`，勾选“获取远程仓库”时保存后立即获取。移除远程仓库前会要求确认。扩展会监听 `.git/config`、refs 和 `FETCH_HEAD`，在终端中修改远程仓库后会自动同步。

### 界面语言

界面和通知跟随 VS Code 的显示语言：`zh-*` 使用简体中文，其余使用英文。设置 `gitRebased.language` 为 `en` 或 `zh` 可以强制切换，无需重载。命令标题和设置说明来自 `package.nls.json` 与 `package.nls.zh-cn.json`。

## 安装

可以在 VS Code 市场中搜索 **Git Rebased**（发布者 `thinkdream`），或者安装 VSIX：

```bash
pnpm install
pnpm run package
code --install-extension git-rebased-0.6.7.vsix
```

从源码运行时，在 VS Code 中打开本目录并使用 **Run Extension (Demo Repo)** 启动配置。它会先构建扩展并打开 `.demo-repo`，其中包含硬冲突、简单冲突和二进制冲突示例。`pnpm run demo:repo` 可以重新生成该目录，`pnpm run watch` 启动监听构建。

## 设置

| 设置项 | 默认值 | 说明 |
| --- | --- | --- |
| `gitRebased.language` | `auto` | `auto` 跟随 VS Code；`en` 或 `zh` 强制面板与通知语言 |
| `gitRebased.autoOpenConflicts` | `true` | 检测到冲突时自动打开冲突对话框 |
| `gitRebased.autoApplyNonConflicting` | `false` | 打开合并修订窗口时自动应用非冲突更改 |
| `gitRebased.collapseUnchangedFragments` | `true` | “折叠未更改的片段”的初始状态 |
| `gitRebased.synchronizeScrolling` | `true` | “同步滚动”的初始状态 |
| `gitRebased.showResolvedFiles` | `true` | “显示已解决的文件”的初始状态 |
| `gitRebased.pullStrategy` | `merge` | 拉取策略：`merge`（`--no-rebase`）、`rebase`（`--rebase`）或 `ff-only`（`--ff-only`） |
| `gitRebased.showScmActions` | `true` | 在源代码管理标题栏显示获取 / 拉取 / 推送 / 提交按钮 |
| `gitRebased.showEditorActions` | `true` | 在编辑器标题栏显示获取 / 拉取 / 推送 / 提交按钮 |
| `gitRebased.showProjectSwitcher` | `true` | 在编辑器标题栏显示项目切换按钮（最近项目与窗口操作） |
| `gitRebased.showStatusBarWidget` | `false` | 在状态栏显示分支组件与冲突计数 |
| `gitRebased.showStatusBarActions` | `false` | 在状态栏分支组件旁显示获取 / 拉取 / 推送 / 提交按钮 |

## 命令

| 命令 | 说明 |
| --- | --- |
| `Git Rebased: 显示冲突` | 为当前仓库打开冲突对话框 |
| `Git Rebased: 手动解决...` | 为冲突文件打开合并修订窗口 |
| `Git Rebased: 解决所有简单冲突` | 解决所有只包含简单冲突的文件 |
| `Git Rebased: 当前文件采用你的版本 / 采用对方版本` | 对当前或选中的冲突文件采用一侧 |
| `Git Rebased: 接受并完成` | 没有未解决冲突时完成当前 Git 操作 |
| `Git Rebased: 中止合并 / 变基...` | 确认后中止当前操作 |
| `Git Rebased: 刷新冲突` | 重新检查所有仓库 |
| `Git Rebased: 打开 Git 视图` | 聚焦 Git 侧边栏视图 |
| `Git Rebased: 显示 Git 历史` | 聚焦历史记录视图 |
| `Git Rebased: 以三栏查看合并结果` | 将当前原生合并提交差异中的文件打开为只读三栏查看 |
| `Git Rebased: 刷新 Git 历史` | 刷新仓库并重新加载历史记录视图 |
| `Git Rebased: 获取所有远程仓库` | 快捷操作：`git fetch --all` |
| `Git Rebased: 拉取` | 快捷操作：按 `gitRebased.pullStrategy` 拉取 |
| `Git Rebased: 推送` | 快捷操作：推送当前分支 |
| `Git Rebased: 提交...` | 快捷操作：打开 Git 侧边栏并聚焦提交消息框 |
| `Git Rebased: 管理远程仓库...` | 打开 Git 远程仓库对话框 |
| `Git Rebased: 添加远程仓库...` | 打开 Git 远程仓库对话框并弹出定义远程仓库弹窗 |
| `Git Rebased: 刷新远程仓库` | 刷新远程仓库视图和对话框 |
| `Git Rebased: 切换项目...` | 打开项目切换快速选择菜单（最近项目与窗口操作），也可点击编辑器标题栏的项目按钮 |
| `Git Rebased: 将项目切换按钮移到标题栏` | 将 `workbench.editor.editorActionsLocation` 设为 `titleBar`，让编辑器操作（包括项目按钮）显示在窗口顶栏 |

树节点上的操作（采用某一侧、还原解决结果、打开文件、获取 / 编辑 / 移除远程仓库、复制远程仓库 URL）显示在树行和视图标题栏中。

## 注意事项

- 合并引擎以行为单位，并对简单冲突做字符级合并。同一位置字符范围重叠的修改属于硬冲突。二进制文件只能选择保留某一侧。
- 中间结果区是自行实现的编辑器，支持输入、选择、剪贴板、撤销重做、自动缩进和输入法，但没有语法高亮、多光标或查找替换。
- **应用更改**要求文件里的所有冲突都已解决。如果钩子、缺少 Git 身份或空提交导致 `--continue` 失败，界面会显示 Git 错误并保持操作打开。
- 冲突检测依赖监听 `.git` 和工作区文件。文件系统丢失事件时，可以使用刷新命令。
- 多根工作区中的多个仓库都会分别检查。命令面板操作作用于当前编辑器所在的仓库，存在多个候选时会弹出快速选择。
- Git 命令以 `GIT_TERMINAL_PROMPT=0` 运行；网络操作带超时（`ls-remote` 20 秒，`fetch` 120 秒）。只读查询使用 `GIT_OPTIONAL_LOCKS=0`，避免后台刷新占用索引锁影响其他 Git 命令。
- 远程仓库对话框编辑的是获取 URL。单独配置的推送 URL 会由 Git 保留并显示在侧边栏提示中，但不会在这里修改。
- 在不受信任的工作区中不会执行 Git 命令，并会显示警告。
- 已在 macOS、Git 2.54 和 VS Code 1.151 上测试。代码只使用标准的 Node、VS Code 与 Git 功能，预期也适用于 Linux 和 Windows。

## 开发

环境要求：Node.js 20+、pnpm 10、Git、VS Code 1.85+。

```bash
pnpm install
pnpm run typecheck         # TypeScript 严格类型检查
pnpm test                  # Vitest 单元与 Git 测试
pnpm run test:ui           # Webview 的 Playwright UI 冒烟测试（使用本地 Chrome）
pnpm run test:integration  # 在真实 VS Code 中运行扩展宿主测试
pnpm run check             # 类型检查 + 单元测试 + 构建
pnpm run test:all          # check + UI 冒烟 + 集成测试
pnpm run screenshots       # 通过 UI 测试页重新生成 docs/images
```

Chrome 不在 macOS 默认位置时设置 `CHROME_PATH`。集成测试会通过 `@vscode/test-electron` 下载 VS Code 并使用临时仓库，需要图形显示环境（Linux CI 上用 `xvfb-run`）。

源码结构：

```
src/core      合并引擎、文档模型、Git 底层操作、工作区状态与提交等操作
src/shared    协议类型、国际化文案、共享校验
src/host      扩展宿主：控制器、仓库管理、面板、树视图、Git 视图提供器
src/webview   浏览器界面：冲突、合并、远程仓库、Git 侧边栏
test          Vitest 测试、UI 测试页与夹具、集成测试
scripts       构建、截图、UI 冒烟测试、演示仓库
docs          架构说明与图片
```

模块边界、合并算法、可编辑结果模型、Git 侧边栏协议和原生快捷按钮案例见 [docs/ARCHITECTURE.zh-CN.md](docs/ARCHITECTURE.zh-CN.md)（英文版：[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)）。发布步骤见 [PUBLISHING.md](PUBLISHING.md)。

## 许可证

[Apache 许可证 2.0](LICENSE)

# 发布指南 / Publishing Guide

本文件说明如何把 Git Rebased 推送到 GitHub 并发布到 **VS Code Marketplace**。面向维护者，不需要随 VSIX 发布。

## 发布物

| 文件 | 用途 |
| --- | --- |
| `git-rebased-<version>.vsix` | VS Code 安装包，可上传 GitHub Release |
| `media/icon.png` | Marketplace 图标（256×256 PNG） |
| `README.md` / `README.zh-CN.md` | 英文与中文说明，Marketplace 使用 `README.md` |
| `CHANGELOG.md` | 版本变更记录 |
| `LICENSE` | Apache License 2.0 |
| `THIRD_PARTY_NOTICES.md` | 随扩展打包的第三方组件（`diff`，BSD-3-Clause）声明 |
| `.github/workflows/release.yml` | 推送 `v*` tag 后构建、创建 GitHub Release，并可选发布 Marketplace |

## 发布信息

当前 `package.json` 中的发布信息：

```json
{
  "name": "git-rebased",
  "publisher": "thinkdream",
  "author": "Allen Yang",
  "license": "Apache-2.0",
  "repository": {
    "type": "git",
    "url": "https://github.com/type-s/vscode-git-rebased.git"
  },
  "homepage": "https://github.com/type-s/vscode-git-rebased#readme",
  "bugs": {
    "url": "https://github.com/type-s/vscode-git-rebased/issues"
  },
  "icon": "media/icon.png"
}
```

扩展 ID 为 `thinkdream.git-rebased`。如果实际 GitHub 仓库名或 Marketplace 发布者 ID 不同，需要同步修改以上字段（以及 `.github/workflows/release.yml` 中不需要改，脚本按通配符查找 VSIX）。命令 ID 和设置键都以 `gitRebased.` 开头，不要随版本或发布者修改。

`package.json` 的 `package` 脚本已去掉 `--allow-missing-repository` 和 `--no-rewrite-relative-links`：`vsce` 会依据 `repository` 把 README 中的相对图片 / 文档链接改写为 GitHub 上的绝对地址。请确保 `docs/images/` 下的截图已经推送到仓库，否则 Marketplace 页面无法显示图片。

## 前置条件

1. 在 GitHub 创建仓库 `https://github.com/type-s/vscode-git-rebased`（公开仓库）。
2. 在 <https://marketplace.visualstudio.com/manage> 创建发布者，确认 Publisher ID 为 `thinkdream`（否则修改 `package.json` 的 `publisher`）。
3. 创建 Azure DevOps Personal Access Token（PAT）：
   - 打开 <https://dev.azure.com> → 用户设置 → Personal access tokens
   - 新建 token，Scopes 选择 **Marketplace → Manage**
   - Organization 选择 **All accessible organizations**
   - 保存 token（只显示一次），后续作为 `VSCE_PAT`
4. 本地安装 Node.js 20+、pnpm 10（`corepack enable pnpm`）。

## 1. 推送到 GitHub

仓库还没有初始化时：

```bash
git init -b main
git add .
git commit -m "feat: initial Git Rebased release"
git remote add origin https://github.com/type-s/vscode-git-rebased.git
git push -u origin main
```

推送前确认没有把本地产物提交进去：`.gitignore` 已忽略 `node_modules/`、`dist/`、`*.vsix`、`.vscode-test/` 和 `.demo-repo/`。

## 2. 本地验证

```bash
pnpm install
pnpm run typecheck
pnpm test
pnpm run test:ui
pnpm run test:integration   # 需要图形显示环境，Linux 上使用 xvfb-run -a
pnpm run package
```

检查生成的 VSIX：

```bash
unzip -l git-rebased-0.7.3.vsix
```

确认包含 `extension/package.json`、`extension/readme.md`、`extension/LICENSE.txt`、`extension/THIRD_PARTY_NOTICES.md`、`extension/media/icon.png`、`extension/dist/extension.js` 以及 `extension/dist/webview/` 下的四个界面产物。

## 3. 发布到 VS Code Marketplace

### 方式 A：本地使用 vsce

```bash
pnpm exec vsce login thinkdream
# 按提示粘贴 Azure DevOps PAT

pnpm run package
pnpm exec vsce publish --packagePath git-rebased-0.7.3.vsix
```

### 方式 B：打 tag 后由 GitHub Actions 发布

```bash
git tag v0.7.3
git push origin v0.7.3
```

`.github/workflows/release.yml` 会：

1. 安装依赖并运行 `pnpm run check`
2. 执行 `pnpm run package` 生成 VSIX
3. 创建 GitHub Release 并附带 `.vsix`
4. 如果仓库配置了 `VSCE_PAT` secret，则调用 `vsce publish` 发布到 Marketplace；未配置时跳过发布步骤

在 GitHub 仓库的 **Settings → Secrets and variables → Actions** 中添加：

| Secret | 值 |
| --- | --- |
| `VSCE_PAT` | 上一步创建的 Azure DevOps Marketplace PAT |

### 验证发布结果

- 打开 <https://marketplace.visualstudio.com/manage>，确认扩展状态为 **Published**
- 在 VS Code 扩展面板搜索 **Git Rebased**，检查图标、README 截图、中文 / 英文说明与版本号
- 用 `code --install-extension thinkdream.git-rebased` 安装一次验证

## 4. 版本发布流程

1. 更新代码与 `CHANGELOG.md`，同时修改 `package.json` 的 `version` 与 README 中的 VSIX 文件名。
2. 本地运行 `pnpm run check` 与 `pnpm run package`。
3. 提交并推送，然后打 tag：

```bash
git add .
git commit -m "release: v0.7.3"
git tag v0.7.3
git push origin main --tags
```

## 常见问题

| 问题 | 处理 |
| --- | --- |
| `ERROR: Publisher 'thinkdream' not found` | 在 Marketplace 创建对应 Publisher，或修改 `package.json` 的 `publisher` 并重新打包 |
| `ERROR: Invalid PAT` | 重新创建 PAT，Scope 勾选 **Marketplace → Manage**，Organization 选择 **All accessible organizations** |
| `Couldn't detect the repository` | 确认 `package.json` 的 `repository.url` 与 GitHub 仓库地址一致 |
| Marketplace 截图不显示 | 确认 `docs/images/` 已推送到 GitHub，且 `repository.url` 指向正确仓库 |
| Marketplace 中文 README 链接打不开 | `README.md` 中的 `README.zh-CN.md` 等相对链接由 `vsce` 改写为 GitHub 地址，确认分支为 `main` 且文件已推送 |
| 安装后和旧版本并存 | 旧实验包使用 `allen.git-rebased`，与正式包 `thinkdream.git-rebased` 是两个不同扩展 ID，卸载旧扩展即可 |
| 集成测试在 Linux 失败 | 使用 `xvfb-run -a pnpm run test:integration`，并确认已安装 Git |

## 本地打包产物

`pnpm run package` 只会构建并生成 `.vsix`，不会上传任何内容。

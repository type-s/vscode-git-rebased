import * as vscode from 'vscode';
import type { RemoteInfo } from '../shared/protocol';
import type { AppController } from './controller';

export type RemotesTreeNode =
  | { kind: 'repo'; root: string; name: string; remotes: RemoteInfo[] }
  | { kind: 'remote'; root: string; repoName: string; remote: RemoteInfo }
  | { kind: 'empty'; root: string; repoName: string };

/** Sidebar "Remotes" view: repositories with their configured remotes. */
export class RemotesTreeProvider implements vscode.TreeDataProvider<RemotesTreeNode> {
  private readonly emitter = new vscode.EventEmitter<RemotesTreeNode | undefined | void>();
  readonly onDidChangeTreeData = this.emitter.event;
  private readonly controller: AppController;

  constructor(controller: AppController) {
    this.controller = controller;
  }

  refresh(): void {
    this.emitter.fire();
  }

  dispose(): void {
    this.emitter.dispose();
  }

  getTreeItem(node: RemotesTreeNode): vscode.TreeItem {
    const t = this.controller.t.bind(this.controller);
    if (node.kind === 'repo') {
      const label = node.name;
      const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.Expanded);
      item.id = `remotes:repo:${node.root}`;
      item.description = this.controller.tc('host.remotes.repoCount', node.remotes.length);
      item.tooltip = `${node.name}\n${node.root}`;
      item.iconPath = new vscode.ThemeIcon('repo');
      item.contextValue = 'remotesRepo';
      return item;
    }
    if (node.kind === 'empty') {
      const item = new vscode.TreeItem(t('host.remotes.emptyNode'), vscode.TreeItemCollapsibleState.None);
      item.id = `remotes:empty:${node.root}`;
      item.iconPath = new vscode.ThemeIcon('info');
      item.contextValue = 'remotesEmpty';
      item.command = {
        command: 'gitRebased.remotes.add',
        title: t('host.remotes.action.add'),
        arguments: [node],
      };
      return item;
    }
    const remote = node.remote;
    const item = new vscode.TreeItem(remote.name, vscode.TreeItemCollapsibleState.None);
    item.id = `remotes:remote:${node.root}:${remote.name}`;
    item.description = remote.url;
    const tip = [`${remote.name}`, `URL: ${remote.url}`];
    if (remote.pushUrl && remote.pushUrl !== remote.url) {
      tip.push(`Push URL: ${remote.pushUrl}`);
    }
    tip.push(node.repoName);
    item.tooltip = tip.join('\n');
    item.iconPath = new vscode.ThemeIcon('cloud');
    item.contextValue = 'gitRemote';
    item.command = {
      command: 'gitRebased.remotes.tree.edit',
      title: t('host.remotes.action.edit'),
      arguments: [node],
    };
    return item;
  }

  getChildren(node?: RemotesTreeNode): RemotesTreeNode[] {
    if (!node) {
      return this.controller.manager
        .buildRemotesState()
        .repos.map((repo) => ({
          kind: 'repo',
          root: repo.root,
          name: repo.name,
          remotes: repo.remotes,
        }));
    }
    if (node.kind === 'repo') {
      if (node.remotes.length === 0) {
        return [{ kind: 'empty', root: node.root, repoName: node.name }];
      }
      return node.remotes.map((remote) => ({
        kind: 'remote',
        root: node.root,
        repoName: node.name,
        remote,
      }));
    }
    return [];
  }
}

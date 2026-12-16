import * as vscode from 'vscode';
import type { ConflictFileInfo } from '../shared/protocol';
import { translateCount } from '../shared/i18n';
import { formatOperationSummary } from '../shared/summary';
import type { AppController } from './controller';
import type { RepoSnapshot } from './repoManager';

export type ConflictTreeNode =
  | { kind: 'root'; root: string; snapshot: RepoSnapshot }
  | { kind: 'resolvedGroup'; root: string; snapshot: RepoSnapshot }
  | { kind: 'file'; root: string; file: ConflictFileInfo; resolved: boolean };

export class ConflictsTreeProvider implements vscode.TreeDataProvider<ConflictTreeNode> {
  private readonly emitter = new vscode.EventEmitter<ConflictTreeNode | undefined | void>();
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

  getTreeItem(node: ConflictTreeNode): vscode.TreeItem {
    const locale = this.controller.locale;
    const t = this.controller.t.bind(this.controller);
    if (node.kind === 'root') {
      const snap = node.snapshot;
      const count = snap.unresolved.length;
      const item = new vscode.TreeItem(t('host.tree.mergeConflicts'), vscode.TreeItemCollapsibleState.Expanded);
      const countText = translateCount(locale, 'conflicts.fileCount', count);
      const repoPrefix = this.controller.manager.getSnapshots().length > 1 ? `${snap.name} · ` : '';
      item.id = `root:${node.root}`;
      item.description = `${repoPrefix}${countText}`;
      const summaryText = formatOperationSummary(locale, snap.state.operation.summary);
      item.tooltip = summaryText ? `${summaryText}\n${snap.root}` : snap.root;
      item.iconPath = new vscode.ThemeIcon(
        'warning',
        new vscode.ThemeColor('list.warningForeground'),
      );
      item.contextValue = 'mergeConflictsRoot';
      item.command = {
        command: 'gitRebased.showConflicts',
        title: t('conflicts.title'),
        arguments: [node.root],
      };
      return item;
    }
    if (node.kind === 'resolvedGroup') {
      const item = new vscode.TreeItem(t('host.tree.resolved'), vscode.TreeItemCollapsibleState.Expanded);
      item.id = `resolved:${node.root}`;
      item.description = translateCount(locale, 'conflicts.fileCount', node.snapshot.resolved.length);
      item.iconPath = new vscode.ThemeIcon(
        'check',
        new vscode.ThemeColor('gitDecoration.addedResourceForeground'),
      );
      item.contextValue = 'resolvedGroup';
      return item;
    }
    const file = node.file;
    const item = new vscode.TreeItem(file.name, vscode.TreeItemCollapsibleState.None);
    item.id = `file:${node.root}:${node.resolved ? 'r' : 'u'}:${file.path}`;
    item.description = file.directory || undefined;
    item.resourceUri = vscode.Uri.file(file.absolutePath);
    const statusText = node.resolved
      ? t('host.tree.resolved')
      : translateCount(locale, 'conflicts.fileCount', file.totalConflicts - file.resolvedConflicts);
    item.tooltip = `${file.path}\n${statusText}`;
    item.iconPath = node.resolved
      ? new vscode.ThemeIcon('check', new vscode.ThemeColor('gitDecoration.addedResourceForeground'))
      : new vscode.ThemeIcon('git-merge', new vscode.ThemeColor('list.warningForeground'));
    item.contextValue = node.resolved ? 'conflictFileResolved' : 'conflictFileUnresolved';
    item.command = node.resolved
      ? {
          command: 'gitRebased.tree.openFile',
          title: t('host.tree.open.tip'),
          arguments: [node],
        }
      : {
          command: 'gitRebased.tree.resolveFile',
          title: t('conflicts.resolveManually'),
          arguments: [node],
        };
    return item;
  }

  getChildren(node?: ConflictTreeNode): ConflictTreeNode[] {
    if (!node) {
      const snapshots = this.controller.manager.getSnapshots();
      return snapshots
        .filter(
          (snap) =>
            snap.unresolved.length > 0 ||
            snap.resolved.length > 0 ||
            snap.inspection.operation.kind !== 'none',
        )
        .map((snapshot) => ({ kind: 'root', root: snapshot.root, snapshot }));
    }
    if (node.kind === 'root') {
      const children: ConflictTreeNode[] = node.snapshot.unresolved.map((file) => ({
        kind: 'file',
        root: node.root,
        file,
        resolved: false,
      }));
      if (node.snapshot.resolved.length > 0) {
        children.push({ kind: 'resolvedGroup', root: node.root, snapshot: node.snapshot });
      }
      return children;
    }
    if (node.kind === 'resolvedGroup') {
      return node.snapshot.resolved.map((file) => ({
        kind: 'file',
        root: node.root,
        file,
        resolved: true,
      }));
    }
    return [];
  }
}

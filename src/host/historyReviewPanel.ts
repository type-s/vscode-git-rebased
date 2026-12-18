import * as vscode from 'vscode';
import path from 'node:path';
import type { MergeInitState, MergeToHost, MergeToWebview } from '../shared/protocol';
import type { AppController } from './controller';
import { buildWebviewHtml, panelOptions } from './webviewHtml';

interface HistoryReviewEntry {
  key: string;
  root: string;
  commit: string;
  relPath: string;
  panel: vscode.WebviewPanel;
  ready: boolean;
  initState: MergeInitState;
}

function reviewKey(root: string, commit: string, relPath: string): string {
  return `${root}\u0000${commit}\u0000${relPath}`;
}

/**
 * Read-only three-pane windows opened from the Git history view. They reuse
 * the Merge Revisions webview bundle in review mode.
 */
export class HistoryReviewPanels {
  private readonly panels = new Map<string, HistoryReviewEntry>();
  private readonly controller: AppController;
  private readonly extensionUri: vscode.Uri;

  constructor(controller: AppController, extensionUri: vscode.Uri) {
    this.controller = controller;
    this.extensionUri = extensionUri;
  }

  isOpen(root: string, commit: string, relPath: string): boolean {
    return this.panels.has(reviewKey(root, commit, relPath));
  }

  isReady(root: string, commit: string, relPath: string): boolean {
    return Boolean(this.panels.get(reviewKey(root, commit, relPath))?.ready);
  }

  async open(root: string, commit: string, relPath: string): Promise<void> {
    const key = reviewKey(root, commit, relPath);
    const existing = this.panels.get(key);
    if (existing) {
      existing.panel.reveal(existing.panel.viewColumn ?? vscode.ViewColumn.Active);
      return;
    }
    const initState = await this.controller.manager.buildHistoryMergeReviewInit(
      root,
      commit,
      relPath,
    );
    const title = this.titleFor(initState, relPath);
    const panel = vscode.window.createWebviewPanel(
      'gitRebased.mergeReview',
      title,
      vscode.ViewColumn.Active,
      panelOptions(this.extensionUri),
    );
    panel.iconPath = vscode.Uri.joinPath(this.extensionUri, 'media', 'icon.png');
    panel.webview.html = buildWebviewHtml(
      panel.webview,
      this.extensionUri,
      'merge',
      this.controller.locale,
    );
    const entry: HistoryReviewEntry = {
      key,
      root,
      commit,
      relPath,
      panel,
      ready: false,
      initState,
    };
    this.panels.set(key, entry);
    panel.webview.onDidReceiveMessage((message: MergeToHost) => {
      void this.handleMessage(entry, message);
    });
    panel.onDidDispose(() => {
      if (this.panels.get(key) === entry) {
        this.panels.delete(key);
      }
    });
  }

  close(root: string, commit: string, relPath: string): void {
    const entry = this.panels.get(reviewKey(root, commit, relPath));
    if (!entry) {
      return;
    }
    this.panels.delete(entry.key);
    entry.panel.dispose();
  }

  closeAll(): void {
    for (const entry of [...this.panels.values()]) {
      this.panels.delete(entry.key);
      entry.panel.dispose();
    }
  }

  updateLocale(): void {
    for (const entry of this.panels.values()) {
      entry.panel.title = this.titleFor(entry.initState, entry.relPath);
      if (entry.ready) {
        void entry.panel.webview.postMessage({
          type: 'locale',
          locale: this.controller.locale,
        } satisfies MergeToWebview);
      }
    }
  }

  private titleFor(initState: MergeInitState, relPath: string): string {
    return this.controller.t('host.panel.mergeReview', {
      name: path.posix.basename(relPath),
      commit: initState.review?.shortHash ?? initState.review?.commit.slice(0, 7) ?? '',
    });
  }

  private async handleMessage(entry: HistoryReviewEntry, message: MergeToHost): Promise<void> {
    switch (message.type) {
      case 'ready':
        entry.ready = true;
        await entry.panel.webview.postMessage({
          type: 'init',
          state: { ...entry.initState, locale: this.controller.locale },
        } satisfies MergeToWebview);
        break;
      case 'close':
        this.panels.delete(entry.key);
        entry.panel.dispose();
        break;
      default:
        break;
    }
  }
}

import * as vscode from 'vscode';
import type { ConflictsToHost, ConflictsToWebview, Notice } from '../shared/protocol';
import type { AppController } from './controller';
import { buildWebviewHtml, panelOptions } from './webviewHtml';

interface PanelEntry {
  panel: vscode.WebviewPanel;
  ready: boolean;
  intentionalClose: boolean;
}

export class ConflictsPanels {
  private readonly panels = new Map<string, PanelEntry>();
  private readonly controller: AppController;
  private readonly extensionUri: vscode.Uri;

  constructor(controller: AppController, extensionUri: vscode.Uri) {
    this.controller = controller;
    this.extensionUri = extensionUri;
  }

  isOpen(root: string): boolean {
    return this.panels.has(root);
  }

  /** True once the webview script has loaded and sent its `ready` message. */
  isReady(root: string): boolean {
    return Boolean(this.panels.get(root)?.ready);
  }

  async open(root: string): Promise<void> {
    const existing = this.panels.get(root);
    if (existing) {
      existing.panel.reveal(existing.panel.viewColumn ?? vscode.ViewColumn.Active);
      this.update(root);
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      'gitRebased.conflicts',
      this.controller.t('host.panel.conflicts'),
      vscode.ViewColumn.Active,
      panelOptions(this.extensionUri),
    );
    panel.iconPath = vscode.Uri.joinPath(this.extensionUri, 'media', 'icon.png');
    const entry: PanelEntry = { panel, ready: false, intentionalClose: false };
    this.panels.set(root, entry);
    panel.webview.html = buildWebviewHtml(
      panel.webview,
      this.extensionUri,
      'conflicts',
      this.controller.locale,
    );

    panel.webview.onDidReceiveMessage((message: ConflictsToHost) => {
      void this.handleMessage(root, message);
    });

    panel.onDidDispose(() => {
      const current = this.panels.get(root);
      if (current?.panel === panel) {
        this.panels.delete(root);
      }
      if (!entry.intentionalClose) {
        this.controller.onConflictsPanelClosed(root, true);
      }
    });
  }

  close(root: string, recordDismissed = false): void {
    const entry = this.panels.get(root);
    if (!entry) {
      return;
    }
    entry.intentionalClose = true;
    this.panels.delete(root);
    entry.panel.dispose();
    if (recordDismissed) {
      this.controller.onConflictsPanelClosed(root, true);
    }
  }

  closeAll(): void {
    for (const root of [...this.panels.keys()]) {
      this.close(root, false);
    }
  }

  update(root: string): void {
    const entry = this.panels.get(root);
    if (!entry || !entry.ready) {
      return;
    }
    const message: ConflictsToWebview = {
      type: 'update',
      state: this.controller.currentState(root),
    };
    void entry.panel.webview.postMessage(message);
  }

  updateAll(): void {
    for (const root of this.panels.keys()) {
      this.update(root);
    }
  }

  updateLocale(): void {
    for (const [root, entry] of this.panels) {
      entry.panel.title = this.controller.t('host.panel.conflicts');
      if (entry.ready) {
        void entry.panel.webview.postMessage({
          type: 'locale',
          locale: this.controller.locale,
        } satisfies ConflictsToWebview);
        this.update(root);
      }
    }
  }

  notice(root: string, notice: Notice): void {
    const entry = this.panels.get(root);
    if (entry?.ready) {
      void entry.panel.webview.postMessage({ type: 'notice', notice } satisfies ConflictsToWebview);
    }
  }

  private async sendInit(root: string): Promise<void> {
    const entry = this.panels.get(root);
    if (!entry) {
      return;
    }
    const message: ConflictsToWebview = {
      type: 'init',
      locale: this.controller.locale,
      state: this.controller.currentState(root),
      showResolvedFiles: this.controller.showResolvedFilesSetting(),
    };
    await entry.panel.webview.postMessage(message);
  }

  private async handleMessage(root: string, message: ConflictsToHost): Promise<void> {
    const entry = this.panels.get(root);
    if (!entry) {
      return;
    }
    try {
      switch (message.type) {
        case 'ready':
          entry.ready = true;
          await this.sendInit(root);
          break;
        case 'close':
          this.close(root, true);
          break;
        case 'refresh':
          await this.controller.refresh('command');
          this.update(root);
          break;
        case 'resolveAllSimple':
          await this.controller.resolveAllSimple(root, 'dialog');
          break;
        case 'acceptAndFinish':
          await this.controller.finishOperation(root, 'dialog');
          break;
        case 'abort':
          await this.controller.abortOperation(root, 'dialog');
          break;
        case 'resolveManually':
          await this.controller.resolveManually(root, message.path);
          break;
        case 'acceptSide':
          await this.controller.acceptSide(root, message.path, message.side, 'dialog');
          break;
        case 'revertResolution':
          await this.controller.revertResolution(root, message.path, 'dialog');
          break;
        case 'openFile':
          await this.controller.openRepoFile(root, message.path, Boolean(message.reveal));
          break;
        case 'setLocaleHint':
          break;
        default:
          break;
      }
    } catch (error) {
      this.notice(root, {
        level: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

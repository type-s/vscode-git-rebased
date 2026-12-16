import * as vscode from 'vscode';
import path from 'node:path';
import { getBlameInfo, inspectRepo } from '../core/git';
import type {
  MergeInitState,
  MergeToHost,
  MergeToWebview,
} from '../shared/protocol';
import type { AppController } from './controller';
import { buildWebviewHtml, panelOptions } from './webviewHtml';

interface MergePanelEntry {
  key: string;
  root: string;
  relPath: string;
  panel: vscode.WebviewPanel;
  ready: boolean;
  intentionalClose: boolean;
  initState: MergeInitState;
}

function panelKey(root: string, relPath: string): string {
  return `${root}\u0000${relPath}`;
}

export class MergePanels {
  private readonly panels = new Map<string, MergePanelEntry>();
  private readonly controller: AppController;
  private readonly extensionUri: vscode.Uri;

  constructor(controller: AppController, extensionUri: vscode.Uri) {
    this.controller = controller;
    this.extensionUri = extensionUri;
  }

  isOpen(root: string, relPath: string): boolean {
    return this.panels.has(panelKey(root, relPath));
  }

  /** True once the webview script has loaded and sent its `ready` message. */
  isReady(root: string, relPath: string): boolean {
    return Boolean(this.panels.get(panelKey(root, relPath))?.ready);
  }

  hasAnyForRepo(root: string): boolean {
    for (const entry of this.panels.values()) {
      if (entry.root === root) {
        return true;
      }
    }
    return false;
  }

  async open(root: string, relPath: string): Promise<void> {
    const key = panelKey(root, relPath);
    const existing = this.panels.get(key);
    if (existing) {
      existing.panel.reveal(existing.panel.viewColumn ?? vscode.ViewColumn.Active);
      return;
    }
    let initState: MergeInitState;
    try {
      initState = await this.controller.manager.buildMergeInit(root, relPath);
    } catch (error) {
      this.controller.showError(error);
      return;
    }
    const title = this.controller.t('host.panel.merge', { name: path.posix.basename(relPath) });
    const panel = vscode.window.createWebviewPanel(
      'gitRebased.merge',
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
    const entry: MergePanelEntry = {
      key,
      root,
      relPath,
      panel,
      ready: false,
      intentionalClose: false,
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
      if (!entry.intentionalClose) {
        this.controller.onMergePanelClosed(root, relPath);
      }
    });
  }

  close(root: string, relPath: string): void {
    const entry = this.panels.get(panelKey(root, relPath));
    if (!entry) {
      return;
    }
    entry.intentionalClose = true;
    this.panels.delete(entry.key);
    entry.panel.dispose();
  }

  closeForRepo(root: string): void {
    for (const entry of [...this.panels.values()]) {
      if (entry.root === root) {
        this.close(entry.root, entry.relPath);
      }
    }
  }

  closeAll(): void {
    for (const entry of [...this.panels.values()]) {
      this.close(entry.root, entry.relPath);
    }
  }

  updateLocale(): void {
    for (const entry of this.panels.values()) {
      entry.panel.title = this.controller.t('host.panel.merge', {
        name: path.posix.basename(entry.relPath),
      });
      if (entry.ready) {
        void entry.panel.webview.postMessage({
          type: 'locale',
          locale: this.controller.locale,
        } satisfies MergeToWebview);
      }
    }
  }

  notice(root: string, relPath: string, level: 'info' | 'success' | 'warning' | 'error', message: string): void {
    const entry = this.panels.get(panelKey(root, relPath));
    if (entry?.ready) {
      void entry.panel.webview.postMessage({
        type: 'notice',
        notice: { level, message },
      } satisfies MergeToWebview);
    }
  }

  private async sendInit(entry: MergePanelEntry): Promise<void> {
    const state: MergeInitState = { ...entry.initState, locale: this.controller.locale };
    await entry.panel.webview.postMessage({ type: 'init', state } satisfies MergeToWebview);
  }

  private async handleMessage(entry: MergePanelEntry, message: MergeToHost): Promise<void> {
    const { root, relPath } = entry;
    const { manager } = this.controller;
    switch (message.type) {
      case 'ready':
        entry.ready = true;
        await this.sendInit(entry);
        break;
      case 'apply':
        try {
          await manager.applyTextResult(root, relPath, message.resultLines);
        } catch (error) {
          const text = error instanceof Error ? error.message : String(error);
          this.notice(
            root,
            relPath,
            'error',
            this.controller.t('merge.toast.applyFailed', { message: text }),
          );
          return;
        }
        this.close(root, relPath);
        await this.controller.onMergeApplied(root, relPath);
        break;
      case 'applyBinary':
        try {
          await manager.applyBinaryResult(root, relPath, message.side);
        } catch (error) {
          const text = error instanceof Error ? error.message : String(error);
          this.notice(
            root,
            relPath,
            'error',
            this.controller.t('merge.toast.applyFailed', { message: text }),
          );
          return;
        }
        this.close(root, relPath);
        await this.controller.onMergeApplied(root, relPath);
        break;
      case 'save':
        try {
          await manager.savePartial(root, relPath, message.resultLines, message.savedState);
        } catch (error) {
          const text = error instanceof Error ? error.message : String(error);
          this.notice(
            root,
            relPath,
            'error',
            this.controller.t('merge.toast.saveFailed', { message: text }),
          );
          return;
        }
        this.close(root, relPath);
        await this.controller.onMergeSaved(root, relPath);
        break;
      case 'compareClipboard':
        await this.controller.compareWithClipboard(root, relPath, message.resultLines);
        break;
      case 'blame':
        await this.handleBlame(entry, message.requestId, message.line, message.side);
        break;
      default:
        break;
    }
  }

  private async handleBlame(
    entry: MergePanelEntry,
    requestId: number,
    line: number,
    side: 'left' | 'right',
  ): Promise<void> {
    const reply = (payload: Omit<Extract<MergeToWebview, { type: 'blameResult' }>, 'type' | 'requestId'>) => {
      void entry.panel.webview.postMessage({
        type: 'blameResult',
        requestId,
        ...payload,
      } satisfies MergeToWebview);
    };
    try {
      const inspection = await inspectRepo(entry.root);
      const ref = side === 'left' ? inspection.sideRefs.left : inspection.sideRefs.right;
      const info = await getBlameInfo(entry.root, ref, entry.relPath, line);
      if (info) {
        reply({ info });
      } else {
        reply({ error: this.controller.t('host.blame.unavailable') });
      }
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      reply({ error: this.controller.t('merge.toast.blameFailed', { message: text }) });
    }
  }
}

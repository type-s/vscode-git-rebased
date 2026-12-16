import * as vscode from 'vscode';
import type {
  Notice,
  RemoteStartAction,
  RemotesToHost,
  RemotesToWebview,
} from '../shared/protocol';
import type { AppController } from './controller';
import { buildWebviewHtml, panelOptions } from './webviewHtml';

interface RemotesPanelEntry {
  panel: vscode.WebviewPanel;
  ready: boolean;
  pendingAction?: RemoteStartAction;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Singleton panel hosting the JetBrains-style "Git Remotes" dialog and its
 * nested Define Remote / confirmation modals.
 */
export class RemotesPanel {
  private entry: RemotesPanelEntry | null = null;
  private readonly controller: AppController;
  private readonly extensionUri: vscode.Uri;

  constructor(controller: AppController, extensionUri: vscode.Uri) {
    this.controller = controller;
    this.extensionUri = extensionUri;
  }

  isOpen(): boolean {
    return this.entry !== null;
  }

  /** True once the webview script has loaded and sent its `ready` message. */
  isReady(): boolean {
    return Boolean(this.entry?.ready);
  }

  async open(startAction?: RemoteStartAction): Promise<void> {
    const existing = this.entry;
    if (existing) {
      existing.panel.reveal(existing.panel.viewColumn ?? vscode.ViewColumn.Active);
      if (startAction) {
        if (existing.ready) {
          await existing.panel.webview.postMessage({
            type: 'startAction',
            action: startAction,
          } satisfies RemotesToWebview);
        } else {
          existing.pendingAction = startAction;
        }
      }
      if (existing.ready) {
        await existing.panel.webview.postMessage({
          type: 'update',
          state: this.controller.currentRemotesState(),
        } satisfies RemotesToWebview);
      }
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      'gitRebased.remotes',
      this.controller.t('host.panel.remotes'),
      vscode.ViewColumn.Active,
      panelOptions(this.extensionUri),
    );
    panel.iconPath = vscode.Uri.joinPath(this.extensionUri, 'media', 'icon.png');
    const entry: RemotesPanelEntry = {
      panel,
      ready: false,
      pendingAction: startAction,
    };
    this.entry = entry;
    panel.webview.html = buildWebviewHtml(
      panel.webview,
      this.extensionUri,
      'remotes',
      this.controller.locale,
    );

    panel.webview.onDidReceiveMessage((message: RemotesToHost) => {
      void this.handleMessage(entry, message);
    });
    panel.onDidDispose(() => {
      if (this.entry === entry) {
        this.entry = null;
      }
    });
  }

  close(): void {
    const entry = this.entry;
    if (!entry) {
      return;
    }
    this.entry = null;
    entry.panel.dispose();
  }

  dispose(): void {
    this.close();
  }

  update(): void {
    const entry = this.entry;
    if (!entry?.ready) {
      return;
    }
    void entry.panel.webview.postMessage({
      type: 'update',
      state: this.controller.currentRemotesState(),
    } satisfies RemotesToWebview);
  }

  updateLocale(): void {
    const entry = this.entry;
    if (!entry) {
      return;
    }
    entry.panel.title = this.controller.t('host.panel.remotes');
    if (entry.ready) {
      void entry.panel.webview.postMessage({
        type: 'locale',
        locale: this.controller.locale,
      } satisfies RemotesToWebview);
      this.update();
    }
  }

  notice(notice: Notice): void {
    const entry = this.entry;
    if (entry?.ready) {
      void entry.panel.webview.postMessage({ type: 'notice', notice } satisfies RemotesToWebview);
    }
  }

  private async sendInit(entry: RemotesPanelEntry): Promise<void> {
    await entry.panel.webview.postMessage({
      type: 'init',
      locale: this.controller.locale,
      state: this.controller.currentRemotesState(),
    } satisfies RemotesToWebview);
    if (entry.pendingAction) {
      const action = entry.pendingAction;
      entry.pendingAction = undefined;
      await entry.panel.webview.postMessage({
        type: 'startAction',
        action,
      } satisfies RemotesToWebview);
    }
  }

  private async replyOperation(
    entry: RemotesPanelEntry,
    requestId: number,
    result: { ok: boolean; error?: string; warning?: string },
  ): Promise<void> {
    await entry.panel.webview.postMessage({
      type: 'operationResult',
      requestId,
      ok: result.ok,
      ...(result.error !== undefined ? { error: result.error } : {}),
      ...(result.warning !== undefined ? { warning: result.warning } : {}),
      state: this.controller.currentRemotesState(),
    } satisfies RemotesToWebview);
  }

  private async handleMessage(entry: RemotesPanelEntry, message: RemotesToHost): Promise<void> {
    if (this.entry !== entry) {
      return;
    }
    try {
      switch (message.type) {
        case 'ready':
          entry.ready = true;
          await this.sendInit(entry);
          break;
        case 'close':
          this.close();
          break;
        case 'checkUrl': {
          try {
            const result = await this.controller.remoteCheckUrl(message.repoRoot, message.url);
            await entry.panel.webview.postMessage({
              type: 'urlCheckResult',
              requestId: message.requestId,
              ok: result.ok,
              ...(result.error !== undefined ? { error: result.error } : {}),
            } satisfies RemotesToWebview);
          } catch (error) {
            await entry.panel.webview.postMessage({
              type: 'urlCheckResult',
              requestId: message.requestId,
              ok: false,
              error: messageOf(error),
            } satisfies RemotesToWebview);
          }
          break;
        }
        case 'addRemote': {
          try {
            const result = await this.controller.remoteAdd(
              message.repoRoot,
              message.name,
              message.url,
              message.fetch,
            );
            await this.replyOperation(entry, message.requestId, {
              ok: true,
              ...(result.warning !== undefined ? { warning: result.warning } : {}),
            });
          } catch (error) {
            await this.replyOperation(entry, message.requestId, {
              ok: false,
              error: messageOf(error),
            });
          }
          break;
        }
        case 'updateRemote': {
          try {
            const result = await this.controller.remoteEdit(
              message.repoRoot,
              message.oldName,
              message.oldUrl,
              message.name,
              message.url,
              message.fetch,
            );
            await this.replyOperation(entry, message.requestId, {
              ok: true,
              ...(result.warning !== undefined ? { warning: result.warning } : {}),
            });
          } catch (error) {
            await this.replyOperation(entry, message.requestId, {
              ok: false,
              error: messageOf(error),
            });
          }
          break;
        }
        case 'removeRemote': {
          try {
            await this.controller.remoteRemove(message.repoRoot, message.name);
            await this.replyOperation(entry, message.requestId, { ok: true });
          } catch (error) {
            await this.replyOperation(entry, message.requestId, {
              ok: false,
              error: messageOf(error),
            });
          }
          break;
        }
        case 'fetchRemote': {
          try {
            await this.controller.remoteFetch(message.repoRoot, message.name);
            await this.replyOperation(entry, message.requestId, { ok: true });
          } catch (error) {
            await this.replyOperation(entry, message.requestId, {
              ok: false,
              error: messageOf(error),
            });
          }
          break;
        }
        default:
          break;
      }
    } catch (error) {
      console.error('[git-rebased] remotes panel error:', error);
    }
  }
}

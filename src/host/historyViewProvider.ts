import * as vscode from 'vscode';
import type {
  HistoryToHost,
  HistoryToWebview,
} from '../shared/protocol';
import {
  HISTORY_MAX_LIMIT,
  HISTORY_PAGE_SIZE,
} from '../core/history';
import type { AppController } from './controller';
import { buildWebviewHtml, webviewOptions } from './webviewHtml';

/**
 * Webview view for the Git history list: commits with expandable merge
 * commits whose handled files open in the read-only three-pane review window.
 */
export class HistoryViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  private view: vscode.WebviewView | undefined;
  private ready = false;
  private scrollTopPending = false;
  private limit = HISTORY_PAGE_SIZE;
  private updateTimer: NodeJS.Timeout | null = null;
  private updateSeq = 0;
  private disposed = false;
  private readonly controller: AppController;
  private readonly extensionUri: vscode.Uri;

  constructor(controller: AppController, extensionUri: vscode.Uri) {
    this.controller = controller;
    this.extensionUri = extensionUri;
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    this.ready = false;
    view.webview.options = webviewOptions(this.extensionUri);
    view.webview.html = buildWebviewHtml(
      view.webview,
      this.extensionUri,
      'history',
      this.controller.locale,
    );
    view.webview.onDidReceiveMessage((message: HistoryToHost) => {
      void this.handleMessage(message);
    });
    view.onDidChangeVisibility(() => {
      if (view.visible) {
        this.update(true);
      }
    });
    view.onDidDispose(() => {
      if (this.view === view) {
        this.view = undefined;
        this.ready = false;
      }
    });
  }

  isReady(): boolean {
    return this.ready && this.view !== undefined;
  }

  dispose(): void {
    this.disposed = true;
    if (this.updateTimer) {
      clearTimeout(this.updateTimer);
      this.updateTimer = null;
    }
    this.view = undefined;
    this.ready = false;
  }

  update(immediate = false): void {
    if (this.disposed || !this.ready || !this.view) {
      return;
    }
    if (!this.view.visible) {
      return;
    }
    if (this.updateTimer) {
      clearTimeout(this.updateTimer);
      this.updateTimer = null;
    }
    if (immediate) {
      void this.pushState('update');
      return;
    }
    this.updateTimer = setTimeout(() => {
      this.updateTimer = null;
      void this.pushState('update');
    }, 150);
  }

  updateLocale(): void {
    if (this.ready && this.view) {
      void this.view.webview.postMessage({
        type: 'locale',
        locale: this.controller.locale,
      } satisfies HistoryToWebview);
    }
  }

  scrollToTop(): void {
    if (this.ready && this.view) {
      void this.postMessage({ type: 'scrollToTop' });
      return;
    }
    this.scrollTopPending = true;
  }

  private async pushState(kind: 'init' | 'update'): Promise<void> {
    const seq = ++this.updateSeq;
    try {
      const state = await this.controller.buildHistoryState(this.limit);
      if (seq !== this.updateSeq || !this.ready || !this.view || this.disposed) {
        return;
      }
      if (kind === 'init') {
        await this.view.webview.postMessage({
          type: 'init',
          locale: this.controller.locale,
          state,
        } satisfies HistoryToWebview);
      } else {
        await this.view.webview.postMessage({
          type: 'update',
          state,
        } satisfies HistoryToWebview);
      }
    } catch (error) {
      console.error('[git-rebased] failed to build Git history state:', error);
    }
  }

  private async handleMessage(message: HistoryToHost): Promise<void> {
    try {
      switch (message.type) {
        case 'ready':
          this.ready = true;
          await this.pushState('init');
          if (this.scrollTopPending && this.ready && this.view) {
            this.scrollTopPending = false;
            await this.postMessage({ type: 'scrollToTop' });
          }
          break;
        case 'refresh':
          await this.controller.refresh('command');
          await this.pushState('update');
          break;
        case 'selectRepo':
          this.limit = HISTORY_PAGE_SIZE;
          this.controller.selectGitViewRepo(message.root);
          await this.pushState('update');
          break;
        case 'loadMore':
          if (this.limit < HISTORY_MAX_LIMIT) {
            this.limit = Math.min(HISTORY_MAX_LIMIT, this.limit + HISTORY_PAGE_SIZE);
          }
          await this.pushState('update');
          break;
        case 'loadCommitFiles': {
          try {
            const files = await this.controller.loadHistoryCommitFiles(
              message.repoRoot,
              message.hash,
            );
            await this.postMessage({
              type: 'commitFiles',
              repoRoot: message.repoRoot,
              hash: message.hash,
              files,
            });
          } catch (error) {
            const text = error instanceof Error ? error.message : String(error);
            await this.postMessage({
              type: 'commitFiles',
              repoRoot: message.repoRoot,
              hash: message.hash,
              error: text,
            });
          }
          break;
        }
        case 'copyText': {
          try {
            await vscode.env.clipboard.writeText(message.text);
            await this.postMessage({
              type: 'notice',
              notice: {
                level: 'success',
                message: this.controller.t(
                  message.kind === 'hash'
                    ? 'history.toast.copiedHash'
                    : 'history.toast.copiedMessage',
                ),
              },
            });
          } catch (error) {
            const text = error instanceof Error ? error.message : String(error);
            await this.postMessage({
              type: 'notice',
              notice: {
                level: 'error',
                message: this.controller.t('history.toast.copyFailed', { message: text }),
              },
            });
          }
          break;
        }
        case 'openMergeReview':
          await this.controller.openHistoryMergeReview(
            message.repoRoot,
            message.hash,
            message.path,
          );
          break;
        case 'openCommitDiff':
          await this.controller.openHistoryCommitDiff(
            message.repoRoot,
            message.hash,
            message.path,
            message.oldPath,
            message.status,
          );
          break;
        default:
          break;
      }
    } catch (error) {
      console.error('[git-rebased] history view message failed:', error);
    }
  }

  private async postMessage(message: HistoryToWebview): Promise<void> {
    if (this.ready && this.view) {
      await this.view.webview.postMessage(message);
    }
  }
}

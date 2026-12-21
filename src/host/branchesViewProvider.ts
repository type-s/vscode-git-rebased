import * as vscode from 'vscode';
import type {
  BranchesState,
  BranchesToHost,
  BranchesToWebview,
} from '../shared/protocol';
import type { AppController } from './controller';
import { buildWebviewHtml, webviewOptions } from './webviewHtml';

/**
 * Sidebar webview view for Git branches: local/remote branch lists with quick
 * checkout and conflict prompts, shown as a collapsible drawer in the
 * Git Rebased activity-bar container.
 */
export class BranchesViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  private view: vscode.WebviewView | undefined;
  private ready = false;
  private filterFocusPending = false;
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
      'branches',
      this.controller.locale,
    );
    view.webview.onDidReceiveMessage((message: BranchesToHost) => {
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
    }, 120);
  }

  updateLocale(): void {
    if (this.ready && this.view) {
      void this.view.webview.postMessage({
        type: 'locale',
        locale: this.controller.locale,
      } satisfies BranchesToWebview);
    }
  }

  /** Reveal and focus the branch filter input in the webview. */
  focusFilter(): void {
    if (this.ready && this.view) {
      void this.postMessage({ type: 'focusFilter' });
      return;
    }
    this.filterFocusPending = true;
  }

  private async pushState(kind: 'init' | 'update'): Promise<void> {
    const seq = ++this.updateSeq;
    try {
      const state = await this.controller.buildBranchesState();
      if (seq !== this.updateSeq || !this.ready || !this.view || this.disposed) {
        return;
      }
      if (kind === 'init') {
        await this.view.webview.postMessage({
          type: 'init',
          locale: this.controller.locale,
          state,
        } satisfies BranchesToWebview);
      } else {
        await this.view.webview.postMessage({
          type: 'update',
          state,
        } satisfies BranchesToWebview);
      }
    } catch (error) {
      console.error('[git-rebased] failed to build branches state:', error);
    }
  }

  private async postMessage(message: BranchesToWebview): Promise<void> {
    if (this.ready && this.view) {
      await this.view.webview.postMessage(message);
    }
  }

  private async handleMessage(message: BranchesToHost): Promise<void> {
    try {
      switch (message.type) {
        case 'ready':
          this.ready = true;
          await this.pushState('init');
          if (this.filterFocusPending && this.ready && this.view) {
            this.filterFocusPending = false;
            await this.postMessage({ type: 'focusFilter' });
          }
          break;
        case 'refresh':
          await this.controller.refresh('command');
          await this.pushState('update');
          break;
        case 'selectRepo':
          this.controller.selectGitViewRepo(message.root);
          await this.pushState('update');
          break;
        case 'checkout': {
          const outcome = await this.controller.branchCheckout(
            message.repoRoot,
            message.target,
            message.strategy,
          );
          const state = await this.controller.buildBranchesState();
          await this.postMessage({
            type: 'checkoutResult',
            requestId: message.requestId,
            repoRoot: message.repoRoot,
            target: message.target,
            state,
            ...outcome,
          });
          break;
        }
        case 'resolveConflicts':
          await this.controller.showConflicts(message.repoRoot);
          break;
        default:
          break;
      }
    } catch (error) {
      console.error('[git-rebased] branches view message failed:', error);
      if (message.type === 'checkout' && this.ready) {
        let state: BranchesState | undefined;
        try {
          state = await this.controller.buildBranchesState();
        } catch {
          state = undefined;
        }
        if (state) {
          await this.postMessage({
            type: 'checkoutResult',
            requestId: message.requestId,
            status: 'error',
            repoRoot: message.repoRoot,
            target: message.target,
            state,
            error: this.controller.t('host.branches.error.switch', {
              message: error instanceof Error ? error.message : String(error),
            }),
          });
        }
      }
    }
  }
}

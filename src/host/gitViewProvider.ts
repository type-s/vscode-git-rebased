import * as vscode from 'vscode';
import type {
  GitViewOperationResult,
  GitViewToHost,
  GitViewToWebview,
  Notice,
} from '../shared/protocol';
import type { AppController, GitOperationOutcome } from './controller';
import { buildWebviewHtml, webviewOptions } from './webviewHtml';

/**
 * Webview view for the IDEA-style Git sidebar: one-click Fetch / Pull / Push /
 * Remotes buttons plus the Commit tool window (changes tree, amend, message,
 * Commit and Commit and Push).
 */
export class GitViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  private view: vscode.WebviewView | undefined;
  private ready = false;
  private pendingFocusComposer = false;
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
      'gitview',
      this.controller.locale,
    );
    view.webview.onDidReceiveMessage((message: GitViewToHost) => {
      void this.handleMessage(message);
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
    this.view = undefined;
    this.ready = false;
  }

  update(): void {
    if (!this.ready || !this.view) {
      return;
    }
    void this.view.webview.postMessage({
      type: 'update',
      state: this.controller.buildGitViewState(),
    } satisfies GitViewToWebview);
  }

  updateLocale(): void {
    if (!this.view) {
      return;
    }
    if (this.ready) {
      void this.view.webview.postMessage({
        type: 'locale',
        locale: this.controller.locale,
      } satisfies GitViewToWebview);
      this.update();
    }
  }

  notice(notice: Notice): void {
    if (this.ready && this.view) {
      void this.view.webview.postMessage({ type: 'notice', notice } satisfies GitViewToWebview);
    }
  }

  /** Focus the commit message box; queued until the webview reports ready. */
  focusComposer(): void {
    if (this.ready && this.view) {
      this.pendingFocusComposer = false;
      void this.view.webview.postMessage({ type: 'focusComposer' } satisfies GitViewToWebview);
      return;
    }
    this.pendingFocusComposer = true;
  }

  private async sendResult(
    requestId: number,
    outcome: GitOperationOutcome,
  ): Promise<void> {
    if (!this.ready || !this.view) {
      return;
    }
    const message: GitViewToWebview = {
      type: 'operationResult',
      requestId,
      ok: outcome.ok,
      ...(outcome.canceled ? { canceled: true } : {}),
      ...(outcome.error !== undefined ? { error: outcome.error } : {}),
      ...(outcome.warning !== undefined ? { warning: outcome.warning } : {}),
      ...(outcome.successMessage !== undefined
        ? { successMessage: outcome.successMessage }
        : {}),
      ...(outcome.clearDraft ? { clearDraft: true } : {}),
      state: this.controller.buildGitViewState(),
    };
    await this.view.webview.postMessage(message);
  }

  private async runOperation(
    requestId: number,
    operation: () => Promise<GitOperationOutcome>,
  ): Promise<void> {
    let outcome: GitOperationOutcome;
    try {
      outcome = await operation();
    } catch (error) {
      outcome = { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
    await this.sendResult(requestId, outcome);
  }

  private async handleMessage(message: GitViewToHost): Promise<void> {
    try {
      switch (message.type) {
        case 'ready':
          this.ready = true;
          if (this.view) {
            await this.view.webview.postMessage({
              type: 'init',
              locale: this.controller.locale,
              state: this.controller.buildGitViewState(),
            } satisfies GitViewToWebview);
            if (this.pendingFocusComposer) {
              this.pendingFocusComposer = false;
              await this.view.webview.postMessage({
                type: 'focusComposer',
              } satisfies GitViewToWebview);
            }
          }
          break;
        case 'refresh':
          await this.controller.refresh('command');
          this.update();
          break;
        case 'selectRepo':
          this.controller.selectGitViewRepo(message.root);
          break;
        case 'fetch':
          await this.runOperation(message.requestId, () =>
            this.controller.gitViewFetch(message.repoRoot),
          );
          break;
        case 'pull':
          await this.runOperation(message.requestId, () =>
            this.controller.gitViewPull(message.repoRoot, message.strategy),
          );
          break;
        case 'push':
          await this.runOperation(message.requestId, () =>
            this.controller.gitViewPush(message.repoRoot),
          );
          break;
        case 'commit':
          await this.runOperation(message.requestId, () =>
            this.controller.gitViewCommit(
              message.repoRoot,
              message.message,
              message.amend,
              message.paths,
              message.push,
            ),
          );
          break;
        case 'continueOperation':
          await this.runOperation(message.requestId, () =>
            this.controller.gitViewContinue(message.repoRoot),
          );
          break;
        case 'rollback':
          await this.controller.gitViewRollback(message.repoRoot, message.paths);
          break;
        case 'abortOperation':
          await this.controller.gitViewAbort(message.repoRoot);
          break;
        case 'showDiff':
          await this.controller.gitViewShowDiff(message.repoRoot, message.path);
          break;
        case 'openFile':
          await this.controller.openRepoFile(message.repoRoot, message.path, false);
          break;
        case 'resolveFile':
          await this.controller.resolveManually(message.repoRoot, message.path);
          break;
        case 'resolveConflicts':
          await this.controller.showConflicts(message.repoRoot);
          break;
        case 'manageRemotes':
          await this.controller.commandManageRemotes();
          break;
        case 'manageBranches':
          await this.controller.commandManageBranches(message.repoRoot);
          break;
        case 'setPullStrategy':
          await this.controller.setGitViewPullStrategy(message.strategy);
          this.update();
          break;
        default:
          break;
      }
    } catch (error) {
      console.error('[git-rebased] git view message failed:', error);
    }
  }
}

// Keep the result type referenced for consumers of the protocol.
export type { GitViewOperationResult };

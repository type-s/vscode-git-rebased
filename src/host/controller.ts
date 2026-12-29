import * as vscode from 'vscode';
import * as os from 'node:os';
import * as path from 'node:path';
import { promises as fs } from 'node:fs';
import { absolutePathFor, runGitBuffer } from '../core/git';
import { RECENT_PROJECTS_LIMIT, type RecentProject } from '../core/recentProjects';
import {
  BranchCheckoutError,
  BranchCreateError,
  BranchMergeError,
  branchTargetLabel,
  checkoutBranch,
  createBranch,
  isValidBranchName,
  mergeBranch,
  readBranches,
} from '../core/branches';
import {
  parseNativeGitObjectUri,
  readCommitChangedFiles,
  readCommitSummary,
  readHistoryLog,
  readMergeCommitFiles,
  type CommitSummary,
} from '../core/history';
import {
  OperationError,
  commitChanges,
  fetchAllRemotes,
  pullChanges,
  pushChanges,
  rollbackPaths,
  type PullStrategy,
} from '../core/operations';
import {
  createTranslator,
  translateCount,
  type Locale,
  type MessageKey,
  type MessageParams,
  type Translator,
} from '../shared/i18n';
import type {
  BranchCheckoutStatus,
  BranchCheckoutStrategy,
  BranchCheckoutTarget,
  BranchRepoState,
  BranchesState,
  ConflictFileInfo,
  ConflictsState,
  GitChangeStatus,
  GitViewActiveRepo,
  GitViewFileInfo,
  GitViewLastCommit,
  GitViewState,
  HistoryActiveRepo,
  HistoryCommitFileInfo,
  HistoryFileStatus,
  HistoryState,
  OperationKind,
  PullStrategy as ProtocolPullStrategy,
  RemoteStartAction,
  RemotesState,
  SideName,
} from '../shared/protocol';
import { formatOperationSummary } from '../shared/summary';
import { ConflictsPanels } from './conflictsPanel';
import { ConflictsTreeProvider, type ConflictTreeNode } from './conflictsTree';
import { getLocale, setting } from './locale';
import { MergePanels } from './mergePanel';
import { GitViewProvider } from './gitViewProvider';
import { HistoryReviewPanels } from './historyReviewPanel';
import { HistoryViewProvider } from './historyViewProvider';
import { OpenWindowsRegistry, type OpenWindowInfo } from './openWindows';
import { currentWorkspaceProject, RecentProjectsStore } from './recentProjectsStore';
import { BranchesViewProvider } from './branchesViewProvider';
import { RemotesPanel } from './remotesPanel';
import { RemotesTreeProvider, type RemotesTreeNode } from './remotesTree';
import { RepoManager, type RefreshReason, type RepoSnapshot } from './repoManager';

type NoticeSource = 'dialog' | 'tree' | 'command';

type QuickActionKind = 'fetch' | 'pull' | 'push';

export interface NativeMergeDiffTarget {
  root: string;
  commit: string;
  path: string;
}

export interface BranchCheckoutOutcome {
  status: BranchCheckoutStatus;
  branch?: string;
  createdTracking?: boolean;
  successMessage?: string;
  conflicts?: string[];
  operation?: OperationKind;
  warning?: string;
  error?: string;
}

function emptyConflictsState(): ConflictsState {
  return {
    operation: {
      kind: 'none',
      summary: { type: 'none' },
      leftLabel: 'HEAD',
      rightLabel: '',
      currentBranch: '',
      canAbort: false,
    },
    unresolved: [],
    resolved: [],
    canResolveAllSimple: false,
    canFinish: false,
  };
}

interface ConflictPickItem extends vscode.QuickPickItem {
  root: string;
  relPath: string;
}

interface MergeBranchPickItem extends vscode.QuickPickItem {
  ref: string;
  branchLabel: string;
}

export interface GitOperationOutcome {
  ok: boolean;
  canceled?: boolean;
  error?: string;
  warning?: string;
  successMessage?: string;
  clearDraft?: boolean;
}

const RECENT_MESSAGES_KEY = 'gitRebased.recentMessages.v1';

function posixBaseName(relPath: string): string {
  const index = relPath.lastIndexOf('/');
  return index >= 0 ? relPath.slice(index + 1) : relPath;
}

function posixDirName(relPath: string): string {
  const index = relPath.lastIndexOf('/');
  return index > 0 ? relPath.slice(0, index) : '';
}

function isPullStrategy(value: unknown): value is PullStrategy {
  return value === 'merge' || value === 'rebase' || value === 'ff-only';
}

export class AppController implements vscode.Disposable {
  readonly manager: RepoManager;
  readonly conflictsPanels: ConflictsPanels;
  readonly mergePanels: MergePanels;
  readonly treeProvider: ConflictsTreeProvider;
  readonly remotesPanel: RemotesPanel;
  readonly branchesViewProvider: BranchesViewProvider;
  readonly remotesTreeProvider: RemotesTreeProvider;
  readonly gitViewProvider: GitViewProvider;
  readonly historyViewProvider: HistoryViewProvider;
  readonly historyReviewPanels: HistoryReviewPanels;
  readonly recentProjects: RecentProjectsStore;
  readonly openWindows: OpenWindowsRegistry;

  private readonly treeView: vscode.TreeView<ConflictTreeNode>;
  private readonly remotesTreeView: vscode.TreeView<RemotesTreeNode>;
  private readonly statusBar: vscode.StatusBarItem;
  private readonly gitWidgetBar: vscode.StatusBarItem;
  private readonly quickFetchBar: vscode.StatusBarItem;
  private readonly quickPullBar: vscode.StatusBarItem;
  private readonly quickPushBar: vscode.StatusBarItem;
  private readonly quickCommitBar: vscode.StatusBarItem;
  private quickBusy: QuickActionKind | null = null;
  private readonly workspaceState: vscode.Memento;
  private gitViewRepoRoot: string | null = null;
  private readonly commitSummaryCache = new Map<string, Promise<CommitSummary | null>>();
  private nativeMergeContextSeq = 0;
  private recentMessages: Record<string, string[]> = {};
  private fileWatchTimer: NodeJS.Timeout | null = null;
  private readonly disposables: vscode.Disposable[] = [];
  private readonly dismissed = new Map<string, string>();
  private readonly lastAutoOpened = new Map<string, string>();
  private readonly lastNotified = new Map<string, string>();
  private readonly extensionUri: vscode.Uri;
  private translator: Translator;
  private currentLocale: Locale;
  private focusTimer: NodeJS.Timeout | null = null;
  private disposed = false;

  constructor(context: vscode.ExtensionContext) {
    this.extensionUri = context.extensionUri;
    this.workspaceState = context.workspaceState;
    const storedMessages = context.workspaceState.get<Record<string, string[]>>(RECENT_MESSAGES_KEY);
    if (storedMessages && typeof storedMessages === 'object') {
      this.recentMessages = storedMessages;
    }
    this.currentLocale = getLocale();
    this.translator = createTranslator(this.currentLocale);
    this.manager = new RepoManager(context);
    this.conflictsPanels = new ConflictsPanels(this, this.extensionUri);
    this.mergePanels = new MergePanels(this, this.extensionUri);
    this.treeProvider = new ConflictsTreeProvider(this);
    this.treeView = vscode.window.createTreeView('gitRebased.conflictsView', {
      treeDataProvider: this.treeProvider,
      showCollapseAll: true,
    });
    this.remotesPanel = new RemotesPanel(this, this.extensionUri);
    this.branchesViewProvider = new BranchesViewProvider(this, this.extensionUri);
    this.remotesTreeProvider = new RemotesTreeProvider(this);
    this.remotesTreeView = vscode.window.createTreeView('gitRebased.remotesView', {
      treeDataProvider: this.remotesTreeProvider,
      showCollapseAll: false,
    });
    this.gitViewProvider = new GitViewProvider(this, this.extensionUri);
    this.historyViewProvider = new HistoryViewProvider(this, this.extensionUri);
    this.historyReviewPanels = new HistoryReviewPanels(this, this.extensionUri);
    this.recentProjects = new RecentProjectsStore(context);
    this.openWindows = new OpenWindowsRegistry(context);
    this.statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
    this.statusBar.command = 'gitRebased.showConflicts';
    this.gitWidgetBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 90);
    this.gitWidgetBar.command = 'gitRebased.openGitView';
    this.quickFetchBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 94);
    this.quickFetchBar.command = 'gitRebased.quick.fetch';
    this.quickPullBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 93);
    this.quickPullBar.command = 'gitRebased.quick.pull';
    this.quickPushBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 92);
    this.quickPushBar.command = 'gitRebased.quick.push';
    this.quickCommitBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 91);
    this.quickCommitBar.command = 'gitRebased.quick.commit';
    const fileWatcher = vscode.workspace.createFileSystemWatcher('**/*');
    const onFileEvent = (uri: vscode.Uri) => {
      if (uri.scheme !== 'file') {
        return;
      }
      const fsPath = uri.fsPath;
      if (fsPath.includes(`${path.sep}.git${path.sep}`) || fsPath.endsWith(`${path.sep}.git`)) {
        return;
      }
      this.scheduleFileWatchRefresh();
    };
    fileWatcher.onDidChange(onFileEvent);
    fileWatcher.onDidCreate(onFileEvent);
    fileWatcher.onDidDelete(onFileEvent);
    this.disposables.push(
      this.treeView,
      this.remotesTreeView,
      this.statusBar,
      this.gitWidgetBar,
      this.quickFetchBar,
      this.quickPullBar,
      this.quickPushBar,
      this.quickCommitBar,
      fileWatcher,
      vscode.window.registerWebviewViewProvider('gitRebased.gitView', this.gitViewProvider, {
        webviewOptions: { retainContextWhenHidden: true },
      }),
      vscode.window.registerWebviewViewProvider('gitRebased.historyView', this.historyViewProvider, {
        webviewOptions: { retainContextWhenHidden: true },
      }),
      vscode.window.registerWebviewViewProvider('gitRebased.branchesView', this.branchesViewProvider, {
        webviewOptions: { retainContextWhenHidden: true },
      }),
      vscode.window.tabGroups.onDidChangeTabs(() => {
        void this.updateNativeMergeReviewContext();
      }),
      vscode.window.tabGroups.onDidChangeTabGroups(() => {
        void this.updateNativeMergeReviewContext();
      }),
      this.manager.onDidChange((snapshots, reason) => {
        this.onSnapshotsChanged(snapshots, reason);
      }),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration('gitRebased')) {
          this.onConfigurationChanged(event);
        }
      }),
      vscode.workspace.onDidChangeWorkspaceFolders(() => {
        void this.manager.refresh('folders');
        void this.recordCurrentProject();
        this.updateOpenWindowSelf();
      }),
      vscode.window.onDidChangeActiveTextEditor((editor) => {
        this.gitViewProvider.update();
        this.historyViewProvider.update();
        this.updateGitWidget();
        void this.updateNativeMergeReviewContext();
        if (!editor || editor.document.uri.scheme !== 'file') {
          return;
        }
        if (!this.manager.snapshotForFile(editor.document.uri.fsPath)) {
          void this.manager.refresh('folders');
        }
      }),
      vscode.window.onDidChangeWindowState((state) => {
        if (!state.focused) {
          return;
        }
        this.openWindows.touch();
        if (this.focusTimer) {
          clearTimeout(this.focusTimer);
        }
        this.focusTimer = setTimeout(() => {
          this.focusTimer = null;
          void this.manager.refresh('focus');
        }, 300);
      }),
    );
    this.updateContextKeys([]);
  }

  get locale(): Locale {
    return this.currentLocale;
  }

  t(key: MessageKey, params?: MessageParams): string {
    return this.translator(key, params);
  }

  tc(base: string, count: number): string {
    return translateCount(this.currentLocale, base, count);
  }

  async initialize(): Promise<void> {
    await this.manager.refresh('init');
    await this.recordCurrentProject();
    this.updateOpenWindowSelf();
    this.openWindows.start();
    void this.updateNativeMergeReviewContext();
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    if (this.focusTimer) {
      clearTimeout(this.focusTimer);
      this.focusTimer = null;
    }
    if (this.fileWatchTimer) {
      clearTimeout(this.fileWatchTimer);
      this.fileWatchTimer = null;
    }
    this.mergePanels.closeAll();
    this.conflictsPanels.closeAll();
    this.remotesPanel.dispose();
    this.branchesViewProvider.dispose();
    this.gitViewProvider.dispose();
    this.historyViewProvider.dispose();
    this.historyReviewPanels.closeAll();
    this.openWindows.dispose();
    this.manager.dispose();
    this.treeProvider.dispose();
    this.remotesTreeProvider.dispose();
    for (const disposable of this.disposables) {
      try {
        disposable.dispose();
      } catch {
        // ignore
      }
    }
  }

  // -------------------------------------------------------------------------
  // State queries used by panels and tree
  // -------------------------------------------------------------------------

  currentState(root: string): ConflictsState {
    return this.manager.getSnapshot(root)?.state ?? emptyConflictsState();
  }

  showResolvedFilesSetting(): boolean {
    return setting('showResolvedFiles', true);
  }

  operationName(kind: string): string {
    const key = `host.operation.${kind}` as MessageKey;
    const translated = this.t(key);
    return translated === key ? this.t('host.operation.generic') : translated;
  }

  abortLabel(kind: string): string {
    const key = `host.operation.abortLabel.${kind}` as MessageKey;
    const translated = this.t(key);
    return translated === key ? this.t('host.operation.abortLabel.generic') : translated;
  }

  private updateContextKeys(snapshots: RepoSnapshot[]): void {
    const hasConflicts = snapshots.some((s) => s.unresolved.length > 0);
    const hasOperation = snapshots.some((s) => s.inspection.operation.canAbort);
    void vscode.commands.executeCommand('setContext', 'gitRebased.hasConflicts', hasConflicts);
    void vscode.commands.executeCommand('setContext', 'gitRebased.hasOperation', hasOperation);
    void vscode.commands.executeCommand('setContext', 'gitRebased.hasRepos', snapshots.length > 0);
    void vscode.commands.executeCommand(
      'setContext',
      'gitRebased.quickBusy',
      this.quickBusy !== null,
    );
  }

  private updateStatusBar(): void {
    if (!setting('showStatusBarWidget', false)) {
      this.statusBar.hide();
      return;
    }
    const snapshots = this.manager.getSnapshots();
    const primary =
      snapshots.find((s) => s.unresolved.length > 0) ??
      snapshots.find((s) => s.inspection.operation.kind !== 'none');
    if (!primary) {
      this.statusBar.hide();
      return;
    }
    const count = primary.unresolved.length;
    const summaryText = formatOperationSummary(this.currentLocale, primary.state.operation.summary);
    const opName = summaryText || this.operationName(primary.state.operation.kind);
    this.statusBar.text = `$(git-merge) ${count}`;
    this.statusBar.tooltip =
      count > 0
        ? this.t('host.status.tooltip', { operation: opName, count })
        : this.t('host.status.tooltipNoConflicts');
    this.statusBar.command = {
      command: 'gitRebased.showConflicts',
      title: this.t('conflicts.title'),
      arguments: [primary.root],
    };
    this.statusBar.show();
  }

  private onSnapshotsChanged(snapshots: RepoSnapshot[], reason: RefreshReason): void {
    if (this.disposed) {
      return;
    }
    this.updateContextKeys(snapshots);
    this.treeProvider.refresh();
    this.remotesTreeProvider.refresh();
    this.updateStatusBar();
    this.updateGitWidget();
    this.conflictsPanels.updateAll();
    this.remotesPanel.update();
    this.branchesViewProvider.update();
    this.gitViewProvider.update();
    this.historyViewProvider.update();
    for (const snapshot of snapshots) {
      const { root } = snapshot;
      if (!this.conflictsPanels.isOpen(root) && snapshot.unresolved.length === 0) {
        this.dismissed.delete(root);
        this.lastAutoOpened.delete(root);
      } else if (
        this.dismissed.has(root) &&
        !this.conflictsPanels.isOpen(root) &&
        snapshot.unresolved.length > 0 &&
        (reason === 'action' || reason === 'config')
      ) {
        // The user dismissed the dialog and is resolving files from the tree or
        // the Merge Revisions window: keep the dialog closed for our own actions.
        this.dismissed.set(root, snapshot.signature);
      }
    }
    this.maybeAutoOpen(snapshots);
  }

  private maybeAutoOpen(snapshots: RepoSnapshot[]): void {
    const autoOpen = setting('autoOpenConflicts', true);
    for (const snapshot of snapshots) {
      const { root } = snapshot;
      if (snapshot.unresolved.length === 0) {
        continue;
      }
      const signature = snapshot.signature;
      if (this.conflictsPanels.isOpen(root)) {
        this.lastAutoOpened.set(root, signature);
        continue;
      }
      if (this.mergePanels.hasAnyForRepo(root)) {
        this.lastAutoOpened.set(root, signature);
        continue;
      }
      if (autoOpen) {
        if (
          this.dismissed.get(root) !== signature &&
          this.lastAutoOpened.get(root) !== signature
        ) {
          this.lastAutoOpened.set(root, signature);
          void this.conflictsPanels.open(root);
        }
      } else if (
        this.dismissed.get(root) !== signature &&
        this.lastNotified.get(root) !== signature
      ) {
        this.lastNotified.set(root, signature);
        const text = this.t('host.conflictsDetected', { count: snapshot.unresolved.length });
        void vscode.window.showInformationMessage(text, this.t('host.action.resolve')).then((choice) => {
          if (choice) {
            void this.openConflicts(root);
          }
        });
      }
    }
  }

  // -------------------------------------------------------------------------
  // Configuration
  // -------------------------------------------------------------------------

  private onConfigurationChanged(event: vscode.ConfigurationChangeEvent): void {
    if (event.affectsConfiguration('gitRebased.language')) {
      const next = getLocale();
      if (next !== this.currentLocale) {
        this.currentLocale = next;
        this.translator = createTranslator(next);
        this.conflictsPanels.updateLocale();
        this.mergePanels.updateLocale();
        this.remotesPanel.updateLocale();
        this.branchesViewProvider.updateLocale();
        this.gitViewProvider.updateLocale();
        this.historyViewProvider.updateLocale();
        this.historyReviewPanels.updateLocale();
        this.treeProvider.refresh();
        this.remotesTreeProvider.refresh();
        this.updateStatusBar();
        this.updateGitWidget();
      }
    }
    void this.manager.refresh('config');
  }

  // -------------------------------------------------------------------------
  // Panel lifecycle callbacks
  // -------------------------------------------------------------------------

  onConflictsPanelClosed(root: string, recordDismissed: boolean): void {
    if (recordDismissed) {
      const snapshot = this.manager.getSnapshot(root);
      if (snapshot && snapshot.unresolved.length > 0) {
        this.dismissed.set(root, snapshot.signature);
      }
    }
  }

  onMergePanelClosed(_root: string, _relPath: string): void {
    // Nothing to persist when the user closes a Merge Revisions tab directly.
  }

  async onMergeApplied(root: string, _relPath: string): Promise<void> {
    const snapshot = this.manager.getSnapshot(root);
    const next = snapshot?.unresolved[0];
    if (next) {
      await this.mergePanels.open(root, next.path);
    } else {
      // Return to the Conflicts dialog so Accept and Finish becomes available.
      await this.conflictsPanels.open(root);
      this.conflictsPanels.update(root);
    }
  }

  async onMergeSaved(root: string, _relPath: string): Promise<void> {
    await this.conflictsPanels.open(root);
    this.conflictsPanels.update(root);
  }

  // -------------------------------------------------------------------------
  // Core actions
  // -------------------------------------------------------------------------

  private requireTrusted(): boolean {
    if (!vscode.workspace.isTrusted) {
      void vscode.window.showWarningMessage(this.t('host.untrusted'));
      return false;
    }
    return true;
  }

  private notify(
    root: string,
    source: NoticeSource | 'merge',
    relPath: string | undefined,
    level: 'info' | 'success' | 'warning' | 'error',
    message: string,
    popup = false,
  ): void {
    if (source === 'dialog') {
      this.conflictsPanels.notice(root, { level, message });
    } else if (source === 'merge' && relPath) {
      this.mergePanels.notice(root, relPath, level, message);
    } else if (popup || level === 'error' || level === 'warning') {
      if (level === 'error') {
        void vscode.window.showErrorMessage(message);
      } else if (level === 'warning') {
        void vscode.window.showWarningMessage(message);
      } else {
        void vscode.window.showInformationMessage(message);
      }
    } else {
      vscode.window.setStatusBarMessage(`$(check) ${message}`, 3500);
    }
  }

  showError(error: unknown): void {
    const text = error instanceof Error ? error.message : String(error);
    void vscode.window.showErrorMessage(this.t('host.error.unexpected', { message: text }));
  }

  async refresh(reason: RefreshReason = 'command'): Promise<void> {
    await this.manager.refresh(reason);
  }

  private async openConflicts(root: string): Promise<void> {
    const snapshot = this.manager.getSnapshot(root);
    if (snapshot) {
      this.lastAutoOpened.set(root, snapshot.signature);
    }
    await this.conflictsPanels.open(root);
  }

  async showConflicts(root?: string): Promise<void> {
    if (!this.requireTrusted()) {
      return;
    }
    if (root && !this.manager.getSnapshot(root)) {
      await this.manager.refresh('command');
    }
    const snapshot = root ? this.manager.getSnapshot(root) : this.manager.pickSnapshot();
    if (!snapshot) {
      void vscode.window.showInformationMessage(this.t('host.noRepo'));
      return;
    }
    if (
      snapshot.unresolved.length === 0 &&
      snapshot.resolved.length === 0 &&
      snapshot.inspection.operation.kind === 'none'
    ) {
      void vscode.window.showInformationMessage(this.t('host.noConflicts'));
      await this.manager.refresh('command');
      return;
    }
    await this.openConflicts(snapshot.root);
    this.conflictsPanels.update(snapshot.root);
  }

  async resolveManually(root?: string, relPath?: string): Promise<void> {
    if (!this.requireTrusted()) {
      return;
    }
    if (!root) {
      const snapshot = this.manager.pickSnapshot();
      if (!snapshot) {
        void vscode.window.showInformationMessage(this.t('host.noRepo'));
        return;
      }
      root = snapshot.root;
    }
    let snapshot = this.manager.getSnapshot(root);
    if (!snapshot) {
      await this.manager.refresh('command');
      snapshot = this.manager.getSnapshot(root);
    }
    if (!snapshot) {
      void vscode.window.showInformationMessage(this.t('host.noConflicts'));
      return;
    }
    if (relPath) {
      await this.mergePanels.open(root, relPath);
      return;
    }
    // If the active editor already shows a conflicted file, resolve it directly.
    const activeFile = vscode.window.activeTextEditor?.document.uri.fsPath;
    if (activeFile) {
      const activeSnap = this.manager.snapshotForFile(activeFile);
      if (activeSnap) {
        const rel = path.relative(activeSnap.root, activeFile).split(path.sep).join('/');
        if (activeSnap.unresolved.some((f) => f.path === rel)) {
          await this.mergePanels.open(activeSnap.root, rel);
          return;
        }
      }
    }
    const items: ConflictPickItem[] = [];
    for (const snap of this.manager.getSnapshots()) {
      for (const file of snap.unresolved) {
        items.push({
          label: file.name,
          description: file.directory,
          detail:
            this.manager.getSnapshots().length > 1
              ? `${snap.name} · ${file.path}`
              : file.path,
          root: snap.root,
          relPath: file.path,
        });
      }
    }
    if (items.length === 0) {
      void vscode.window.showInformationMessage(this.t('host.noConflicts'));
      return;
    }
    const picked = await vscode.window.showQuickPick(items, {
      placeHolder: this.t('host.quickPick.placeholder'),
      matchOnDescription: true,
      matchOnDetail: true,
    });
    if (picked) {
      await this.mergePanels.open(picked.root, picked.relPath);
    }
  }

  async acceptSide(
    root: string,
    relPath: string,
    side: SideName,
    source: NoticeSource,
  ): Promise<void> {
    if (!this.requireTrusted()) {
      return;
    }
    try {
      await this.manager.resolveWholeFile(root, relPath, side);
      const name = path.posix.basename(relPath);
      const message = this.t(
        side === 'left' ? 'host.acceptYours.done' : 'host.acceptTheirs.done',
        { file: name },
      );
      this.notify(root, source, relPath, 'success', message);
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      this.notify(root, source, relPath, 'error', this.t('host.error.unexpected', { message: text }));
    }
  }

  async revertResolution(
    root: string,
    relPath: string,
    source: NoticeSource,
  ): Promise<void> {
    if (!this.requireTrusted()) {
      return;
    }
    try {
      await this.manager.revertResolution(root, relPath);
      const name = path.posix.basename(relPath);
      this.notify(
        root,
        source,
        relPath,
        'success',
        this.t('host.revert.done', { file: name }),
      );
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      this.notify(
        root,
        source,
        relPath,
        'error',
        this.t('host.revert.failed', { message: text }),
      );
    }
  }

  async resolveAllSimple(root: string, source: NoticeSource): Promise<void> {
    if (!this.requireTrusted()) {
      return;
    }
    try {
      const count = await this.manager.resolveAllSimple(root);
      if (count > 0) {
        const message = this.tc('host.resolveAllSimple.done', count);
        this.notify(root, source, undefined, 'success', message, true);
      } else {
        this.notify(root, source, undefined, 'info', this.t('host.resolveAllSimple.none'));
      }
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      this.notify(
        root,
        source,
        undefined,
        'error',
        this.t('host.error.unexpected', { message: text }),
      );
    }
  }

  async finishOperation(root: string, source: NoticeSource): Promise<void> {
    if (!this.requireTrusted()) {
      return;
    }
    let result;
    try {
      result = await this.manager.finish(root);
    } catch (error) {
      console.error('[git-rebased] finishOperation failed:', error);
      const text = error instanceof Error ? error.message : String(error);
      if (text === 'UNRESOLVED_CONFLICTS') {
        this.notify(root, source, undefined, 'warning', this.t('host.finish.unresolved'));
      } else {
        this.notify(
          root,
          source,
          undefined,
          'error',
          this.t('host.finish.failed', { message: text }),
        );
      }
      return;
    }

    if (result.unresolvedAfter > 0 || result.kindAfter !== 'none') {
      const message = this.t('host.finish.moreConflicts');
      if (source === 'dialog') {
        this.conflictsPanels.notice(root, { level: 'warning', message });
      } else {
        void vscode.window.showWarningMessage(message);
      }
      if (!this.conflictsPanels.isOpen(root)) {
        await this.conflictsPanels.open(root);
      }
      return;
    }

    const doneKey = (
      {
        merge: 'host.finish.done.merge',
        rebase: 'host.finish.done.rebase',
        cherryPick: 'host.finish.done.cherryPick',
        revert: 'host.finish.done.revert',
      } as Record<string, MessageKey>
    )[result.kindBefore] ?? 'host.finish.done.generic';
    const message = this.t(doneKey);
    this.dismissed.delete(root);
    this.lastAutoOpened.delete(root);
    this.mergePanels.closeForRepo(root);
    this.conflictsPanels.close(root, false);
    void vscode.window.showInformationMessage(message);
    await this.manager.refresh('action');
  }

  async abortOperation(root: string | undefined, source: NoticeSource): Promise<void> {
    if (!this.requireTrusted()) {
      return;
    }
    if (!root) {
      const picked = this.manager.pickSnapshot();
      if (!picked) {
        void vscode.window.showInformationMessage(this.t('host.noRepo'));
        return;
      }
      root = picked.root;
    }
    if (!this.manager.getSnapshot(root)) {
      await this.manager.refresh('command');
    }
    const snapshot = this.manager.getSnapshot(root);
    if (!snapshot || !snapshot.inspection.operation.canAbort) {
      this.notify(root, source, undefined, 'info', this.t('host.abort.unavailable'));
      return;
    }
    const kind = snapshot.inspection.operation.kind;
    const operationLabel = this.operationName(kind);
    const confirmLabel = this.abortLabel(kind);
    const confirm = await vscode.window.showWarningMessage(
      this.t('host.abort.confirm', { operation: operationLabel }),
      { modal: true },
      confirmLabel,
    );
    if (confirm !== confirmLabel) {
      return;
    }
    try {
      await this.manager.abort(root);
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      const message = this.t('host.abort.failed', { message: text });
      if (source === 'dialog') {
        this.conflictsPanels.notice(root, { level: 'error', message });
      } else {
        void vscode.window.showErrorMessage(message);
      }
      return;
    }
    this.dismissed.delete(root);
    this.lastAutoOpened.delete(root);
    this.mergePanels.closeForRepo(root);
    this.conflictsPanels.close(root, false);
    void vscode.window.showInformationMessage(this.t('host.abort.done', { operation: operationLabel }));
    await this.manager.refresh('action');
  }

  async openRepoFile(root: string, relPath: string, reveal: boolean): Promise<void> {
    const abs = absolutePathFor(root, relPath);
    const uri = vscode.Uri.file(abs);
    if (reveal) {
      await vscode.commands.executeCommand('revealFileInOS', uri);
      return;
    }
    try {
      await vscode.window.showTextDocument(uri, { preview: true });
    } catch {
      await vscode.commands.executeCommand('revealFileInOS', uri);
    }
  }

  async compareWithClipboard(
    root: string,
    relPath: string,
    resultLines: string[],
  ): Promise<void> {
    const clipboard = await vscode.env.clipboard.readText();
    if (!clipboard) {
      this.mergePanels.notice(root, relPath, 'info', this.t('merge.toast.clipboardEmpty'));
      return;
    }
    try {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'git-rebased-compare-'));
      const clipboardFile = path.join(dir, 'clipboard.txt');
      const resultFile = path.join(dir, 'result.txt');
      await fs.writeFile(clipboardFile, clipboard, 'utf8');
      await fs.writeFile(resultFile, resultLines.join('\n'), 'utf8');
      const title = this.t('host.compare.title', { file: path.posix.basename(relPath) });
      await vscode.commands.executeCommand(
        'vscode.diff',
        vscode.Uri.file(clipboardFile),
        vscode.Uri.file(resultFile),
        title,
        { preview: true, viewColumn: vscode.ViewColumn.Beside },
      );
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      this.mergePanels.notice(root, relPath, 'error', text);
    }
  }

  // -------------------------------------------------------------------------
  // Command entry points (tree / palette)
  // -------------------------------------------------------------------------

  private nodeRoots(arg: unknown): { root?: string; relPath?: string } {
    if (!arg || typeof arg !== 'object') {
      return {};
    }
    const node = arg as Partial<ConflictTreeNode> & { file?: ConflictFileInfo };
    if (node.kind === 'file' && node.root && node.file) {
      return { root: node.root, relPath: node.file.path };
    }
    if ('root' in node && typeof node.root === 'string') {
      return { root: node.root };
    }
    return {};
  }

  async commandResolveFile(arg?: unknown): Promise<void> {
    const { root, relPath } = this.nodeRoots(arg);
    await this.resolveManually(root, relPath);
  }

  async commandAcceptYours(arg?: unknown): Promise<void> {
    const target = await this.pickFileTarget(arg, 'unresolved');
    if (!target) {
      return;
    }
    await this.acceptSide(target.root, target.relPath, 'left', arg ? 'tree' : 'command');
  }

  async commandAcceptTheirs(arg?: unknown): Promise<void> {
    const target = await this.pickFileTarget(arg, 'unresolved');
    if (!target) {
      return;
    }
    await this.acceptSide(target.root, target.relPath, 'right', arg ? 'tree' : 'command');
  }

  async commandRevert(arg?: unknown): Promise<void> {
    const target = await this.pickFileTarget(arg, 'resolved');
    if (!target) {
      return;
    }
    await this.revertResolution(target.root, target.relPath, 'tree');
  }

  async commandOpenFile(arg?: unknown): Promise<void> {
    const target = await this.pickFileTarget(arg, 'resolved');
    if (!target) {
      return;
    }
    await this.openRepoFile(target.root, target.relPath, false);
  }

  /** Find the file for a palette command: argument, active editor, or a quick pick. */
  private async pickFileTarget(
    arg: unknown,
    mode: 'unresolved' | 'resolved' | 'any',
  ): Promise<{ root: string; relPath: string } | null> {
    const fromNode = this.nodeRoots(arg);
    if (fromNode.root && fromNode.relPath) {
      return { root: fromNode.root, relPath: fromNode.relPath };
    }
    const activeFile = vscode.window.activeTextEditor?.document.uri.fsPath;
    if (activeFile) {
      const snap = this.manager.snapshotForFile(activeFile);
      if (snap) {
        const rel = path.relative(snap.root, activeFile).split(path.sep).join('/');
        const unresolved = snap.unresolved.some((f) => f.path === rel);
        const resolved = snap.resolved.some((f) => f.path === rel);
        if (
          (mode === 'unresolved' && unresolved) ||
          (mode === 'resolved' && resolved) ||
          (mode === 'any' && (unresolved || resolved))
        ) {
          return { root: snap.root, relPath: rel };
        }
      }
    }
    const candidates: ConflictPickItem[] = [];
    const multipleRepos = this.manager.getSnapshots().length > 1;
    for (const snap of this.manager.getSnapshots()) {
      const files =
        mode === 'resolved'
          ? snap.resolved
          : mode === 'unresolved'
            ? snap.unresolved
            : [...snap.unresolved, ...snap.resolved];
      for (const file of files) {
        candidates.push({
          label: file.name,
          description: file.directory,
          detail: multipleRepos ? `${snap.name} · ${file.path}` : file.path,
          root: snap.root,
          relPath: file.path,
        });
      }
    }
    if (candidates.length === 0) {
      void vscode.window.showInformationMessage(this.t('host.noConflicts'));
      return null;
    }
    if (candidates.length === 1) {
      return { root: candidates[0].root, relPath: candidates[0].relPath };
    }
    const picked = await vscode.window.showQuickPick(candidates, {
      placeHolder: this.t('host.quickPick.placeholder'),
      matchOnDescription: true,
      matchOnDetail: true,
    });
    return picked ? { root: picked.root, relPath: picked.relPath } : null;
  }

  async commandResolveSimpleConflicts(): Promise<void> {
    if (!this.requireTrusted()) {
      return;
    }
    const candidates = this.manager
      .getSnapshots()
      .filter((s) => s.state.canResolveAllSimple);
    const snapshot = this.manager.pickSnapshot();
    if (candidates.length === 0) {
      if (snapshot) {
        await this.resolveAllSimple(snapshot.root, 'command');
      } else {
        void vscode.window.showInformationMessage(this.t('host.noRepo'));
      }
      return;
    }
    if (candidates.length === 1) {
      await this.resolveAllSimple(candidates[0].root, 'command');
      return;
    }
    const picked = await vscode.window.showQuickPick(
      candidates.map((s) => ({ label: s.name, description: s.root, root: s.root })),
      { placeHolder: this.t('conflicts.resolveAllSimple') },
    );
    if (picked) {
      await this.resolveAllSimple(picked.root, 'command');
    }
  }

  async commandRefresh(): Promise<void> {
    await this.refresh('command');
  }

  async commandFinishOperation(): Promise<void> {
    if (!this.requireTrusted()) {
      return;
    }
    const snapshot = this.manager.pickSnapshot();
    if (!snapshot) {
      void vscode.window.showInformationMessage(this.t('host.noRepo'));
      return;
    }
    if (snapshot.unresolved.length === 0 && snapshot.resolved.length > 0) {
      await this.finishOperation(snapshot.root, 'command');
      return;
    }
    await this.showConflicts(snapshot.root);
  }

  // -------------------------------------------------------------------------
  // Git branches dialog
  // -------------------------------------------------------------------------

  async buildBranchesState(): Promise<BranchesState> {
    const snapshots = [...this.manager.getSnapshots()].sort(
      (a, b) => a.name.localeCompare(b.name) || a.root.localeCompare(b.root),
    );
    const repos = snapshots.map((snapshot) => ({ root: snapshot.root, name: snapshot.name }));
    const snapshot = this.activeGitViewSnapshot();
    if (!snapshot) {
      return { repos };
    }
    const data = await readBranches(snapshot.root);
    const active: BranchRepoState = {
      root: snapshot.root,
      name: snapshot.name,
      detached: data.detached,
      currentBranch: data.currentBranch,
      ...(data.currentCommitShort ? { currentCommitShort: data.currentCommitShort } : {}),
      operationKind: snapshot.inspection.operation.kind,
      canAbort: snapshot.inspection.operation.canAbort,
      local: data.local,
      remote: data.remote,
    };
    return { repos, activeRepoRoot: snapshot.root, active };
  }

  async branchCheckout(
    root: string,
    target: BranchCheckoutTarget,
    strategy: BranchCheckoutStrategy,
  ): Promise<BranchCheckoutOutcome> {
    if (!this.requireTrusted()) {
      return { status: 'error', error: this.t('host.untrusted') };
    }
    if (!this.manager.getSnapshot(root)) {
      return { status: 'error', error: this.t('host.noRepo') };
    }
    const effectiveStrategy: BranchCheckoutStrategy =
      strategy === 'smart' || strategy === 'force' ? strategy : 'direct';
    try {
      const result = await checkoutBranch(root, target, effectiveStrategy);
      await this.manager.refresh('action');
      const successMessage =
        result.createdTracking && result.upstream
          ? this.t('host.branches.switchedTracking', {
              branch: result.branch,
              upstream: result.upstream,
            })
          : this.t('host.branches.switched', { branch: result.branch });
      let warning: string | undefined;
      if (result.stashConflictPaths?.length) {
        warning = this.t('host.branches.stashConflict', { branch: result.branch });
        const fresh = this.manager.getSnapshot(root);
        if (fresh && fresh.unresolved.length > 0) {
          await this.showConflicts(root);
        }
      } else if (result.warning) {
        warning = this.t('host.branches.stashRestoreWarning', {
          branch: result.branch,
          message: result.warning,
        });
      }
      return {
        status: 'ok',
        branch: result.branch,
        createdTracking: result.createdTracking,
        successMessage,
        ...(warning ? { warning } : {}),
        ...(result.stashConflictPaths?.length
          ? { conflicts: result.stashConflictPaths }
          : {}),
      };
    } catch (error) {
      await this.manager.refresh('action').catch(() => undefined);
      if (error instanceof BranchCheckoutError) {
        switch (error.code) {
          case 'CONFLICT':
            return {
              status: 'conflict',
              conflicts: error.conflictPaths,
            };
          case 'BLOCKED':
            return {
              status: 'blocked',
              operation: error.operationKind ?? 'generic',
            };
          case 'NOT_FOUND':
            return {
              status: 'error',
              error: this.t('host.branches.error.notFound', {
                branch: branchTargetLabel(target),
              }),
            };
          default:
            return {
              status: 'error',
              error: this.t('host.branches.error.switch', { message: error.message }),
            };
        }
      }
      const message = error instanceof Error ? error.message : String(error);
      return {
        status: 'error',
        error: this.t('host.branches.error.switch', { message }),
      };
    }
  }

  async commandManageBranches(arg?: unknown): Promise<void> {
    if (!this.requireTrusted()) {
      return;
    }
    await this.manager.refresh('command');
    if (this.manager.getSnapshots().length === 0) {
      void vscode.window.showInformationMessage(this.t('host.noRepo'));
      return;
    }
    const root = this.repoRootFromArg(arg);
    if (root && this.manager.getSnapshot(root)) {
      this.selectGitViewRepo(root);
    }
    await this.focusBranchesView();
  }

  async focusBranchesView(): Promise<void> {
    try {
      await vscode.commands.executeCommand('gitRebased.branchesView.focus');
    } catch {
      await vscode.commands.executeCommand('workbench.view.extension.gitRebased');
    }
  }

  async commandRefreshBranches(): Promise<void> {
    await this.refresh('command');
    this.branchesViewProvider.update(true);
  }

  private async promptOperationBlocked(
    root: string,
    operationKind: OperationKind | undefined,
    hasConflicts: boolean,
    messageKey: MessageKey,
  ): Promise<void> {
    const action = this.t('host.action.resolve');
    const choice = await vscode.window.showWarningMessage(
      this.t(messageKey, {
        operation: this.operationName(operationKind ?? 'generic'),
      }),
      ...(hasConflicts ? [action] : []),
    );
    if (hasConflicts && choice === action) {
      await this.showConflicts(root);
    }
  }

  async commandMergeBranch(arg?: unknown): Promise<void> {
    if (!this.requireTrusted()) {
      return;
    }
    await this.manager.refresh('command');
    const rootArg = this.repoRootFromArg(arg);
    if (rootArg && this.manager.getSnapshot(rootArg)) {
      this.selectGitViewRepo(rootArg);
    }
    const snapshot = this.activeGitViewSnapshot();
    if (!snapshot) {
      void vscode.window.showInformationMessage(this.t('host.noRepo'));
      return;
    }
    if (snapshot.worktree.detached) {
      void vscode.window.showWarningMessage(this.t('host.gitview.error.detachedHead'));
      return;
    }
    if (!snapshot.worktree.hasHead) {
      void vscode.window.showInformationMessage(this.t('host.merge.noHead'));
      return;
    }
    const operationKind = snapshot.inspection.operation.kind;
    if (operationKind !== 'none' || snapshot.unresolved.length > 0) {
      await this.promptOperationBlocked(
        snapshot.root,
        operationKind,
        snapshot.unresolved.length > 0,
        'host.merge.blocked',
      );
      return;
    }
    let data;
    try {
      data = await readBranches(snapshot.root);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      void vscode.window.showErrorMessage(this.t('host.merge.error', { message }));
      return;
    }
    const items: MergeBranchPickItem[] = [];
    for (const branch of data.local) {
      if (branch.current) {
        continue;
      }
      items.push({
        label: branch.name,
        description: this.t('host.merge.local'),
        detail: branch.subject,
        ref: `refs/heads/${branch.name}`,
        branchLabel: branch.name,
      });
    }
    for (const branch of data.remote) {
      items.push({
        label: branch.displayName,
        description: this.t('host.merge.remote'),
        detail: branch.subject,
        ref: branch.ref,
        branchLabel: branch.displayName,
      });
    }
    if (items.length === 0) {
      void vscode.window.showInformationMessage(this.t('host.merge.noBranches'));
      return;
    }
    const picked = await vscode.window.showQuickPick(items, {
      placeHolder: this.t('host.merge.pickPlaceholder', { branch: data.currentBranch }),
      matchOnDescription: true,
      matchOnDetail: true,
    });
    if (!picked) {
      return;
    }
    await this.performMerge(snapshot.root, picked.ref, picked.branchLabel);
  }

  async performMerge(root: string, ref: string, branchLabel: string): Promise<void> {
    if (!this.requireTrusted()) {
      return;
    }
    if (!this.manager.getSnapshot(root)) {
      await this.manager.refresh('command');
      if (!this.manager.getSnapshot(root)) {
        void vscode.window.showInformationMessage(this.t('host.noRepo'));
        return;
      }
    }
    try {
      const result = await mergeBranch(root, ref, branchLabel);
      await this.manager.refresh('action');
      if (result.conflicts.length > 0) {
        this.dismissed.delete(root);
        this.lastAutoOpened.delete(root);
        await this.showConflicts(root);
        return;
      }
      const current = this.manager.getSnapshot(root)?.worktree.branch ?? '';
      const message = result.alreadyUpToDate
        ? this.t('host.merge.upToDate', { branch: branchLabel, current })
        : this.t('host.merge.success', { branch: branchLabel, current });
      void vscode.window.showInformationMessage(message);
    } catch (error) {
      await this.manager.refresh('action').catch(() => undefined);
      if (error instanceof BranchMergeError) {
        if (error.code === 'BLOCKED') {
          const fresh = this.manager.getSnapshot(root);
          await this.promptOperationBlocked(
            root,
            error.operationKind,
            (fresh?.unresolved.length ?? 0) > 0,
            'host.merge.blocked',
          );
          return;
        }
        if (error.code === 'DETACHED') {
          void vscode.window.showWarningMessage(this.t('host.gitview.error.detachedHead'));
          return;
        }
        if (error.code === 'NOT_FOUND') {
          void vscode.window.showErrorMessage(
            this.t('host.merge.error.notFound', { branch: branchLabel }),
          );
          return;
        }
        void vscode.window.showErrorMessage(
          this.t('host.merge.error', { message: error.message }),
        );
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      void vscode.window.showErrorMessage(this.t('host.merge.error', { message }));
    }
  }

  async commandFilterBranches(): Promise<void> {
    if (!this.requireTrusted()) {
      return;
    }
    await this.focusBranchesView();
    this.branchesViewProvider.focusFilter();
  }

  async commandCreateBranch(arg?: unknown): Promise<void> {
    if (!this.requireTrusted()) {
      return;
    }
    await this.manager.refresh('command');
    const rootArg = this.repoRootFromArg(arg);
    if (rootArg && this.manager.getSnapshot(rootArg)) {
      this.selectGitViewRepo(rootArg);
    }
    const snapshot = this.activeGitViewSnapshot();
    if (!snapshot) {
      void vscode.window.showInformationMessage(this.t('host.noRepo'));
      return;
    }
    const operationKind = snapshot.inspection.operation.kind;
    if (operationKind !== 'none' || snapshot.unresolved.length > 0) {
      await this.promptOperationBlocked(
        snapshot.root,
        operationKind,
        snapshot.unresolved.length > 0,
        'host.branches.create.blocked',
      );
      return;
    }
    let data;
    try {
      data = await readBranches(snapshot.root);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      void vscode.window.showErrorMessage(this.t('host.branches.create.error', { message }));
      return;
    }
    const existing = new Set(data.local.map((branch) => branch.name));
    const baseLabel = data.detached
      ? (data.currentCommitShort ?? 'HEAD')
      : data.currentBranch;
    const name = await vscode.window.showInputBox({
      title: this.t('host.branches.create.title'),
      prompt: this.t('host.branches.create.prompt', { branch: baseLabel }),
      placeHolder: this.t('host.branches.create.placeholder'),
      validateInput: (value) => {
        const trimmed = value.trim();
        if (!trimmed) {
          return this.t('host.branches.create.required');
        }
        if (!isValidBranchName(trimmed)) {
          return this.t('host.branches.create.invalid');
        }
        if (existing.has(trimmed)) {
          return this.t('host.branches.create.exists', { branch: trimmed });
        }
        return undefined;
      },
    });
    if (!name || !name.trim()) {
      return;
    }
    await this.performCreateBranch(snapshot.root, name.trim());
  }

  async performCreateBranch(root: string, name: string): Promise<void> {
    if (!this.requireTrusted()) {
      return;
    }
    if (!this.manager.getSnapshot(root)) {
      await this.manager.refresh('command');
      if (!this.manager.getSnapshot(root)) {
        void vscode.window.showInformationMessage(this.t('host.noRepo'));
        return;
      }
    }
    try {
      const result = await createBranch(root, name);
      await this.manager.refresh('action');
      void vscode.window.showInformationMessage(
        this.t('host.branches.create.success', { branch: result.branch }),
      );
    } catch (error) {
      await this.manager.refresh('action').catch(() => undefined);
      if (error instanceof BranchCreateError) {
        if (error.code === 'BLOCKED') {
          const fresh = this.manager.getSnapshot(root);
          await this.promptOperationBlocked(
            root,
            error.operationKind,
            (fresh?.unresolved.length ?? 0) > 0,
            'host.branches.create.blocked',
          );
          return;
        }
        if (error.code === 'INVALID') {
          void vscode.window.showErrorMessage(this.t('host.branches.create.invalid'));
          return;
        }
        if (error.code === 'EXISTS') {
          void vscode.window.showErrorMessage(
            this.t('host.branches.create.exists', { branch: name.trim() }),
          );
          return;
        }
        void vscode.window.showErrorMessage(
          this.t('host.branches.create.error', { message: error.message }),
        );
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      void vscode.window.showErrorMessage(this.t('host.branches.create.error', { message }));
    }
  }

  // -------------------------------------------------------------------------
  // Git remotes management
  // -------------------------------------------------------------------------

  currentRemotesState(): RemotesState {
    return this.manager.buildRemotesState();
  }

  remoteCheckUrl(root: string, url: string): Promise<{ ok: boolean; error?: string }> {
    return this.manager.checkRemoteUrl(root, url);
  }

  remoteAdd(
    root: string,
    name: string,
    url: string,
    fetch: boolean,
  ): Promise<{ warning?: string }> {
    return this.manager.addRemote(root, name, url, fetch);
  }

  remoteEdit(
    root: string,
    oldName: string,
    oldUrl: string,
    name: string,
    url: string,
    fetch: boolean,
  ): Promise<{ warning?: string }> {
    return this.manager.editRemote(root, oldName, oldUrl, name, url, fetch);
  }

  remoteRemove(root: string, name: string): Promise<void> {
    return this.manager.removeRemote(root, name);
  }

  remoteFetch(root: string, name: string): Promise<void> {
    return this.manager.fetchRemote(root, name);
  }

  private repoRootFromArg(arg: unknown): string | undefined {
    if (typeof arg === 'string') {
      return arg;
    }
    if (arg && typeof arg === 'object' && 'root' in arg) {
      const root = (arg as { root?: unknown }).root;
      if (typeof root === 'string') {
        return root;
      }
    }
    return undefined;
  }

  private remoteFromArg(arg: unknown): { root: string; name: string; url?: string } | null {
    if (!arg || typeof arg !== 'object') {
      return null;
    }
    const node = arg as {
      kind?: string;
      root?: unknown;
      name?: unknown;
      remote?: { name?: unknown; url?: unknown };
    };
    const root = typeof node.root === 'string' ? node.root : undefined;
    if (!root) {
      return null;
    }
    if (node.remote && typeof node.remote.name === 'string') {
      return {
        root,
        name: node.remote.name,
        url: typeof node.remote.url === 'string' ? node.remote.url : undefined,
      };
    }
    if (node.kind === 'remote' && typeof node.name === 'string') {
      return { root, name: node.name };
    }
    return null;
  }

  private async pickRemotesRepoRoot(arg?: unknown): Promise<string | undefined> {
    const explicit = this.repoRootFromArg(arg);
    if (explicit && this.manager.getSnapshot(explicit)) {
      return explicit;
    }
    await this.manager.refresh('command');
    const snapshots = this.manager.getSnapshots();
    if (snapshots.length === 0) {
      void vscode.window.showInformationMessage(this.t('host.noRepo'));
      return undefined;
    }
    if (explicit) {
      return explicit;
    }
    if (snapshots.length === 1) {
      return snapshots[0].root;
    }
    const repos = this.manager.buildRemotesState().repos;
    const picked = await vscode.window.showQuickPick(
      repos.map((repo) => ({
        label: repo.name,
        description: repo.root,
        root: repo.root,
      })),
      { placeHolder: this.t('host.remotes.pickRepo') },
    );
    return picked?.root;
  }

  async commandManageRemotes(): Promise<void> {
    if (!this.requireTrusted()) {
      return;
    }
    await this.manager.refresh('command');
    if (this.manager.getSnapshots().length === 0) {
      void vscode.window.showInformationMessage(this.t('host.noRepo'));
      return;
    }
    await this.remotesPanel.open();
  }

  async commandAddRemote(arg?: unknown): Promise<void> {
    if (!this.requireTrusted()) {
      return;
    }
    const root = await this.pickRemotesRepoRoot(arg);
    if (!root) {
      return;
    }
    const action: RemoteStartAction = { kind: 'add', repoRoot: root };
    await this.remotesPanel.open(action);
  }

  async commandEditRemote(arg?: unknown): Promise<void> {
    if (!this.requireTrusted()) {
      return;
    }
    const target = this.remoteFromArg(arg);
    if (!target) {
      void vscode.window.showInformationMessage(this.t('host.remotes.noTarget'));
      return;
    }
    await this.manager.refresh('command');
    const exists = this.manager
      .getSnapshot(target.root)
      ?.remotes.some((remote) => remote.name === target.name);
    if (!exists) {
      void vscode.window.showInformationMessage(this.t('host.remotes.noTarget'));
      return;
    }
    const action: RemoteStartAction = { kind: 'edit', repoRoot: target.root, name: target.name };
    await this.remotesPanel.open(action);
  }

  async commandRemoveRemote(arg?: unknown): Promise<void> {
    if (!this.requireTrusted()) {
      return;
    }
    const target = this.remoteFromArg(arg);
    if (!target) {
      void vscode.window.showInformationMessage(this.t('host.remotes.noTarget'));
      return;
    }
    await this.manager.refresh('command');
    const snapshot = this.manager.getSnapshot(target.root);
    const remote = snapshot?.remotes.find((r) => r.name === target.name);
    if (!snapshot || !remote) {
      void vscode.window.showInformationMessage(this.t('host.remotes.noTarget'));
      return;
    }
    const removeLabel = this.t('host.remotes.removeConfirm.button');
    const confirm = await vscode.window.showWarningMessage(
      this.t('host.remotes.removeConfirm.message', { name: remote.name, url: remote.url }),
      { modal: true },
      removeLabel,
    );
    if (confirm !== removeLabel) {
      return;
    }
    try {
      await this.manager.removeRemote(target.root, target.name);
      vscode.window.setStatusBarMessage(
        `$(check) ${this.t('host.remotes.removed', { name: target.name })}`,
        3500,
      );
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      void vscode.window.showErrorMessage(this.t('host.remotes.error', { message: text }));
    }
  }

  async commandFetchRemote(arg?: unknown): Promise<void> {
    if (!this.requireTrusted()) {
      return;
    }
    const target = this.remoteFromArg(arg);
    if (!target) {
      void vscode.window.showInformationMessage(this.t('host.remotes.noTarget'));
      return;
    }
    try {
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: this.t('host.remotes.fetching', { name: target.name }),
          cancellable: false,
        },
        () => this.manager.fetchRemote(target.root, target.name),
      );
      vscode.window.setStatusBarMessage(
        `$(check) ${this.t('host.remotes.fetched', { name: target.name })}`,
        3500,
      );
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      void vscode.window.showErrorMessage(this.t('host.remotes.error', { message: text }));
    }
  }

  async commandCopyRemoteUrl(arg?: unknown): Promise<void> {
    const target = this.remoteFromArg(arg);
    if (!target) {
      return;
    }
    let url = target.url;
    if (!url) {
      const remote = this.manager
        .getSnapshot(target.root)
        ?.remotes.find((r) => r.name === target.name);
      url = remote?.url;
    }
    if (!url) {
      return;
    }
    await vscode.env.clipboard.writeText(url);
    vscode.window.setStatusBarMessage(
      `$(check) ${this.t('host.remotes.copied', { name: target.name })}`,
      3000,
    );
  }

  // -------------------------------------------------------------------------
  // Git sidebar view (quick actions + commit tool window)
  // -------------------------------------------------------------------------

  private scheduleFileWatchRefresh(): void {
    if (this.disposed) {
      return;
    }
    if (this.fileWatchTimer) {
      clearTimeout(this.fileWatchTimer);
    }
    this.fileWatchTimer = setTimeout(() => {
      this.fileWatchTimer = null;
      void this.manager.refresh('watch');
    }, 400);
  }

  private activeGitViewSnapshot(): RepoSnapshot | undefined {
    if (this.gitViewRepoRoot) {
      const pinned = this.manager.getSnapshot(this.gitViewRepoRoot);
      if (pinned) {
        return pinned;
      }
    }
    return this.manager.pickSnapshot();
  }

  private pullStrategySetting(): PullStrategy {
    const value = setting<string>('pullStrategy', 'merge');
    return isPullStrategy(value) ? value : 'merge';
  }

  private recentMessagesFor(root: string, lastCommitMessage?: string): string[] {
    const stored = this.recentMessages[root] ?? [];
    const combined: string[] = [];
    if (lastCommitMessage) {
      combined.push(lastCommitMessage);
    }
    for (const message of stored) {
      combined.push(message);
    }
    const unique: string[] = [];
    for (const message of combined) {
      if (message && !unique.includes(message)) {
        unique.push(message);
      }
      if (unique.length >= 20) {
        break;
      }
    }
    return unique;
  }

  private recordRecentMessage(root: string, message: string): void {
    const list = [message, ...(this.recentMessages[root] ?? []).filter((m) => m !== message)].slice(
      0,
      20,
    );
    this.recentMessages = { ...this.recentMessages, [root]: list };
    void this.workspaceState.update(RECENT_MESSAGES_KEY, this.recentMessages);
  }

  buildGitViewState(): GitViewState {
    const snapshots = [...this.manager.getSnapshots()].sort(
      (a, b) => a.name.localeCompare(b.name) || a.root.localeCompare(b.root),
    );
    const repos = snapshots.map((snapshot) => ({ root: snapshot.root, name: snapshot.name }));
    const snapshot = this.activeGitViewSnapshot();
    if (!snapshot) {
      return { repos, pullStrategy: this.pullStrategySetting() };
    }
    const worktree = snapshot.worktree;
    const files: GitViewFileInfo[] = worktree.files.map((file) => ({
      path: file.path,
      absolutePath: absolutePathFor(snapshot.root, file.path),
      name: posixBaseName(file.path),
      directory: posixDirName(file.path),
      ...(file.origPath ? { origPath: file.origPath } : {}),
      status: file.status as GitChangeStatus,
      staged: file.staged,
      hasUnstaged: file.hasUnstaged,
    }));
    const lastCommit: GitViewLastCommit | undefined = worktree.lastCommit
      ? {
          shortHash: worktree.lastCommit.shortHash,
          subject: worktree.lastCommit.subject,
          message: worktree.lastCommit.message,
        }
      : undefined;
    const active: GitViewActiveRepo = {
      root: snapshot.root,
      name: snapshot.name,
      branch: worktree.branch,
      detached: worktree.detached,
      hasHead: worktree.hasHead,
      ...(worktree.upstream ? { upstream: worktree.upstream } : {}),
      ahead: worktree.ahead,
      behind: worktree.behind,
      operation: snapshot.state.operation,
      files,
      conflictCount: snapshot.unresolved.length,
      hasRemotes: snapshot.remotes.length > 0,
      ...(lastCommit ? { lastCommit } : {}),
      recentMessages: this.recentMessagesFor(snapshot.root, lastCommit?.message),
    };
    return {
      repos,
      activeRepoRoot: snapshot.root,
      active,
      pullStrategy: this.pullStrategySetting(),
    };
  }

  async buildHistoryState(limit: number): Promise<HistoryState> {
    const snapshots = [...this.manager.getSnapshots()].sort(
      (a, b) => a.name.localeCompare(b.name) || a.root.localeCompare(b.root),
    );
    const repos = snapshots.map((snapshot) => ({ root: snapshot.root, name: snapshot.name }));
    const snapshot = this.activeGitViewSnapshot();
    if (!snapshot) {
      return { repos };
    }
    const worktree = snapshot.worktree;
    const log = worktree.hasHead
      ? await readHistoryLog(snapshot.root, limit)
      : { commits: [], hasMore: false };
    const active: HistoryActiveRepo = {
      root: snapshot.root,
      name: snapshot.name,
      branch: worktree.branch,
      detached: worktree.detached,
      hasHead: worktree.hasHead,
      commits: log.commits,
      hasMore: log.hasMore,
    };
    return { repos, activeRepoRoot: snapshot.root, active };
  }

  async loadHistoryCommitFiles(root: string, hash: string): Promise<HistoryCommitFileInfo[]> {
    if (!this.manager.getSnapshot(root)) {
      throw new Error('Repository not found.');
    }
    const summary = await readCommitSummary(root, hash);
    if (summary.parents.length > 1) {
      return readMergeCommitFiles(root, hash);
    }
    return readCommitChangedFiles(root, hash);
  }

  async openHistoryCommitDiff(
    root: string,
    hash: string,
    relPath: string,
    oldPath?: string,
    status?: HistoryFileStatus,
  ): Promise<void> {
    try {
      if (!this.manager.getSnapshot(root)) {
        throw new Error('Repository not found.');
      }
      const summary = await readCommitSummary(root, hash);
      const parent = summary.parents[0];
      const gitUri = (abs: string, ref: string): vscode.Uri =>
        vscode.Uri.file(abs).with({
          scheme: 'git',
          query: JSON.stringify({ path: abs, ref }),
        });
      const emptySide = async (filePath: string): Promise<vscode.Uri> => {
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'git-rebased-history-'));
        const ext = path.extname(filePath) || '.txt';
        const target = path.join(dir, `empty${ext}`);
        await fs.writeFile(target, '');
        return vscode.Uri.file(target);
      };
      const fileStatus = status ?? 'modified';
      let originalUri: vscode.Uri;
      let modifiedUri: vscode.Uri;
      if (fileStatus === 'added' || !parent) {
        originalUri = await emptySide(relPath);
        modifiedUri = gitUri(absolutePathFor(root, relPath), summary.hash);
      } else if (fileStatus === 'deleted') {
        originalUri = gitUri(absolutePathFor(root, oldPath ?? relPath), parent);
        modifiedUri = await emptySide(relPath);
      } else {
        originalUri = gitUri(absolutePathFor(root, oldPath ?? relPath), parent);
        modifiedUri = gitUri(absolutePathFor(root, relPath), summary.hash);
      }
      const title = this.t('host.history.diff.title', {
        file: posixBaseName(relPath),
        commit: summary.shortHash,
      });
      await vscode.commands.executeCommand('vscode.diff', originalUri, modifiedUri, title, {
        preview: true,
      });
    } catch (error) {
      this.showError(error);
    }
  }

  async openHistoryMergeReview(root: string, hash: string, relPath: string): Promise<void> {
    try {
      await this.historyReviewPanels.open(root, hash, relPath);
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      if (text === 'NOT_MERGE') {
        void vscode.window.showWarningMessage(this.t('host.history.notMerge'));
        return;
      }
      void vscode.window.showErrorMessage(this.t('host.error.unexpected', { message: text }));
    }
  }

  private collectActiveTabDiffUris(): Array<{ original?: vscode.Uri; modified?: vscode.Uri }> {
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input as unknown;
    if (!input || typeof input !== 'object') {
      return [];
    }
    const asUri = (value: unknown): vscode.Uri | undefined => {
      if (!value || typeof value !== 'object') {
        return undefined;
      }
      const candidate = value as { scheme?: unknown };
      return typeof candidate.scheme === 'string' ? (value as vscode.Uri) : undefined;
    };
    const record = input as Record<string, unknown>;
    const out: Array<{ original?: vscode.Uri; modified?: vscode.Uri }> = [];
    if (Array.isArray(record.textDiffs)) {
      for (const item of record.textDiffs) {
        if (!item || typeof item !== 'object') continue;
        const diff = item as Record<string, unknown>;
        const original = asUri(diff.original);
        const modified = asUri(diff.modified);
        if (original || modified) out.push({ original, modified });
      }
      return out;
    }
    const original = asUri(record.original);
    const modified = asUri(record.modified);
    if (original || modified) {
      out.push({ original, modified });
    }
    return out;
  }

  private getCommitSummaryCached(root: string, ref: string): Promise<CommitSummary | null> {
    const key = `${root}\u0000${ref}`;
    let pending = this.commitSummaryCache.get(key);
    if (!pending) {
      pending = readCommitSummary(root, ref).catch(() => null);
      this.commitSummaryCache.set(key, pending);
      if (this.commitSummaryCache.size > 300) {
        const oldest = this.commitSummaryCache.keys().next().value;
        if (oldest !== undefined) {
          this.commitSummaryCache.delete(oldest);
        }
      }
    }
    return pending;
  }

  /**
   * Files changed in a merge commit that are currently open in a native Git
   * diff/multi-diff editor (e.g. clicked in the Source Control Graph tree).
   */
  async activeNativeMergeTargets(): Promise<NativeMergeDiffTarget[]> {
    const targets: NativeMergeDiffTarget[] = [];
    const seen = new Set<string>();
    for (const diff of this.collectActiveTabDiffUris()) {
      const modified = parseNativeGitObjectUri(diff.modified);
      if (!modified) {
        continue;
      }
      const original = parseNativeGitObjectUri(diff.original);
      const snapshot =
        this.manager.snapshotForFile(modified.path) ??
        (original ? this.manager.snapshotForFile(original.path) : undefined);
      if (!snapshot) {
        continue;
      }
      const rel = path.relative(snapshot.root, modified.path);
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
        continue;
      }
      const summary = await this.getCommitSummaryCached(snapshot.root, modified.ref);
      if (!summary || summary.parents.length < 2) {
        continue;
      }
      if (original && !summary.parents.includes(original.ref)) {
        continue;
      }
      const relPath = rel.split(path.sep).join('/');
      const key = `${snapshot.root}\u0000${summary.hash}\u0000${relPath}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      targets.push({ root: snapshot.root, commit: summary.hash, path: relPath });
    }
    return targets;
  }

  private async updateNativeMergeReviewContext(): Promise<void> {
    if (this.disposed) {
      return;
    }
    const seq = ++this.nativeMergeContextSeq;
    let available = false;
    try {
      available = (await this.activeNativeMergeTargets()).length > 0;
    } catch (error) {
      console.warn('[git-rebased] failed to detect native merge diff:', error);
    }
    if (seq !== this.nativeMergeContextSeq || this.disposed) {
      return;
    }
    void vscode.commands.executeCommand(
      'setContext',
      'gitRebased.nativeMergeReviewAvailable',
      available,
    );
  }

  async commandReviewNativeMerge(): Promise<void> {
    if (!this.requireTrusted()) {
      return;
    }
    const targets = await this.activeNativeMergeTargets();
    if (targets.length === 0) {
      void vscode.window.showInformationMessage(this.t('host.history.noActiveMergeDiff'));
      return;
    }
    let target = targets[0];
    if (targets.length > 1) {
      const items = targets.map((item) => ({
        label: posixBaseName(item.path),
        description: posixDirName(item.path),
        detail: `${item.commit.slice(0, 7)} · ${item.path}`,
        target: item,
      }));
      const picked = await vscode.window.showQuickPick(items, {
        placeHolder: this.t('host.history.pickNativeMergeFile'),
      });
      if (!picked) {
        return;
      }
      target = picked.target;
    }
    await this.openHistoryMergeReview(target.root, target.commit, target.path);
  }

  async focusHistoryView(): Promise<void> {
    try {
      await vscode.commands.executeCommand('gitRebased.historyView.focus');
    } catch {
      await vscode.commands.executeCommand('workbench.view.extension.gitRebased');
    }
  }

  async commandOpenHistoryView(): Promise<void> {
    await this.focusHistoryView();
  }

  async commandRefreshHistory(): Promise<void> {
    await this.refresh('command');
    this.historyViewProvider.update(true);
  }

  async commandScrollHistoryToTop(): Promise<void> {
    await this.focusHistoryView();
    this.historyViewProvider.scrollToTop();
  }

  updateGitWidget(): void {
    const state = this.buildGitViewState();
    const active = state.active;
    if (!active) {
      this.gitWidgetBar.hide();
      this.quickFetchBar.hide();
      this.quickPullBar.hide();
      this.quickPushBar.hide();
      this.quickCommitBar.hide();
      return;
    }
    if (setting('showStatusBarWidget', false)) {
      let tracking = '';
      if (!active.detached && active.upstream) {
        if (active.ahead > 0) {
          tracking += ` $(arrow-up)${active.ahead}`;
        }
        if (active.behind > 0) {
          tracking += ` $(arrow-down)${active.behind}`;
        }
      }
      this.gitWidgetBar.text = `$(git-branch) ${active.branch}${tracking}`;
      const trackingText = active.upstream ? ` → ${active.upstream}` : '';
      this.gitWidgetBar.tooltip = this.t('host.gitview.widget.tooltip', {
        branch: active.branch,
        tracking: trackingText,
        changes: active.files.length,
      });
      this.gitWidgetBar.show();
    } else {
      this.gitWidgetBar.hide();
    }

    const showQuick = setting('showStatusBarActions', false);
    const strategy = this.t(`gitview.strategy.${state.pullStrategy}` as MessageKey);
    const configure = (
      item: vscode.StatusBarItem,
      kind: QuickActionKind | null,
      icon: string,
      tooltip: string,
    ) => {
      item.text = kind !== null && this.quickBusy === kind ? '$(sync~spin)' : icon;
      item.tooltip = tooltip;
      if (showQuick) {
        item.show();
      } else {
        item.hide();
      }
    };
    configure(this.quickFetchBar, 'fetch', '$(repo-fetch)', this.t('gitview.tip.fetch'));
    configure(
      this.quickPullBar,
      'pull',
      '$(repo-pull)',
      this.t('gitview.tip.pull', { strategy }),
    );
    configure(this.quickPushBar, 'push', '$(repo-push)', this.t('gitview.tip.push'));
    configure(this.quickCommitBar, null, '$(git-commit)', this.t('gitview.tip.commit'));
  }

  private setQuickActionBusy(kind: QuickActionKind | null): void {
    this.quickBusy = kind;
    void vscode.commands.executeCommand('setContext', 'gitRebased.quickBusy', kind !== null);
    this.updateGitWidget();
  }

  async focusGitView(): Promise<void> {
    try {
      await vscode.commands.executeCommand('gitRebased.gitView.focus');
    } catch {
      await vscode.commands.executeCommand('workbench.view.extension.gitRebased');
    }
  }

  async commandOpenGitView(): Promise<void> {
    await this.focusGitView();
  }

  // -------------------------------------------------------------------------
  // Projects & windows (quick pick menu in the main window)
  // -------------------------------------------------------------------------

  async recordCurrentProject(): Promise<void> {
    const entry = currentWorkspaceProject();
    if (!entry) {
      return;
    }
    try {
      await this.recentProjects.record(entry);
    } catch (error) {
      console.warn('[git-rebased] failed to record recent project:', error);
    }
  }

  async listRecentProjects(): Promise<RecentProject[]> {
    const vscodeRecent = await this.readVSCodeRecentProjects();
    const stored = await this.recentProjects.list();
    if (vscodeRecent.length === 0) {
      return stored;
    }
    const seen = new Set(vscodeRecent.map((item) => item.uri));
    const merged = [...vscodeRecent, ...stored.filter((item) => !seen.has(item.uri))];
    return merged.slice(0, RECENT_PROJECTS_LIMIT * 2);
  }

  private uriComponentToUriString(value: unknown): string | undefined {
    if (typeof value === 'string') {
      return value;
    }
    if (!value || typeof value !== 'object') {
      return undefined;
    }
    const record = value as Record<string, unknown>;
    if (typeof record.scheme === 'string' && typeof record.path === 'string') {
      try {
        return vscode.Uri.from({
          scheme: record.scheme,
          authority: typeof record.authority === 'string' ? record.authority : '',
          path: record.path,
          query: typeof record.query === 'string' ? record.query : '',
          fragment: typeof record.fragment === 'string' ? record.fragment : '',
        }).toString();
      } catch {
        return undefined;
      }
    }
    if (typeof record.external === 'string') {
      return record.external;
    }
    return undefined;
  }

  private parseVSCodeRecentProjects(raw: unknown): RecentProject[] {
    if (!raw || typeof raw !== 'object') {
      return [];
    }
    const workspaces = (raw as { workspaces?: unknown }).workspaces;
    if (!Array.isArray(workspaces)) {
      return [];
    }
    const result: RecentProject[] = [];
    const seen = new Set<string>();
    for (const item of workspaces) {
      if (!item || typeof item !== 'object') {
        continue;
      }
      const entry = item as Record<string, unknown>;
      const label = typeof entry.label === 'string' ? entry.label.trim() : '';
      let uri: string | undefined;
      let kind: RecentProject['kind'] = 'folder';
      const workspace = entry.workspace;
      if (workspace && typeof workspace === 'object') {
        uri = this.uriComponentToUriString((workspace as Record<string, unknown>).configPath);
        kind = 'workspace';
      } else if (entry.folderUri) {
        uri = this.uriComponentToUriString(entry.folderUri);
      }
      if (!uri || seen.has(uri)) {
        continue;
      }
      seen.add(uri);
      const parsed = vscode.Uri.parse(uri);
      const fsPath = parsed.fsPath || parsed.path;
      const base = path.basename(fsPath).replace(kind === 'workspace' ? /\.code-workspace$/i : /$^/, '');
      result.push({ uri, name: label || base || uri, kind, lastOpened: 0 });
    }
    return result;
  }

  /** Read VS Code's own "Recently Opened" list (same data as the Welcome page). */
  private async readVSCodeRecentProjects(): Promise<RecentProject[]> {
    try {
      const raw = await vscode.commands.executeCommand<unknown>('_workbench.getRecentlyOpened');
      return this.parseVSCodeRecentProjects(raw);
    } catch {
      return [];
    }
  }

  currentProjectUri(): string | undefined {
    return currentWorkspaceProject()?.uri;
  }

  private async openProject(project: RecentProject, forceNewWindow: boolean): Promise<void> {
    const uri = vscode.Uri.parse(project.uri);
    try {
      await this.recentProjects.record({
        uri: project.uri,
        name: project.name,
        kind: project.kind,
      });
    } catch (error) {
      console.warn('[git-rebased] failed to update recent projects:', error);
    }
    try {
      const options = forceNewWindow ? { forceNewWindow: true } : { forceReuseWindow: true };
      await vscode.commands.executeCommand('vscode.openFolder', uri, options);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      void vscode.window.showErrorMessage(message);
    }
  }

  private async removeRecentProject(uri: string): Promise<void> {
    try {
      await this.recentProjects.remove(uri);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      void vscode.window.showErrorMessage(message);
    }
  }

  async commandProjectsUseTitleBar(): Promise<void> {
    const config = vscode.workspace.getConfiguration('workbench.editor');
    if (config.get<string>('editorActionsLocation') !== 'titleBar') {
      await config.update('editorActionsLocation', 'titleBar', vscode.ConfigurationTarget.Global);
    }
    void vscode.window.showInformationMessage(this.t('host.projects.titleBar.enabled'));
  }

  async listOpenWindows(): Promise<OpenWindowInfo[]> {
    return this.openWindows.list();
  }

  private updateOpenWindowSelf(): void {
    const project = currentWorkspaceProject();
    const name = project?.name || vscode.workspace.name || '';
    this.openWindows.updateWorkspace({ name, uri: project?.uri, kind: project?.kind });
  }

  private async focusOpenWindow(info: OpenWindowInfo): Promise<void> {
    if (info.id === this.openWindows.selfId) {
      return;
    }
    if (info.uri) {
      const uri = vscode.Uri.parse(info.uri);
      const name = info.name || uri.fsPath || uri.path || info.uri;
      // Opening a folder/workspace that is already open makes VS Code focus the
      // existing window instead of creating a duplicate one.
      await this.openProject(
        { uri: info.uri, name, kind: info.kind ?? 'folder', lastOpened: 0 },
        true,
      );
      return;
    }
    await vscode.commands.executeCommand('workbench.action.switchWindow');
  }

  async commandProjectsSwitch(): Promise<void> {
    interface ProjectPickItem extends vscode.QuickPickItem {
      project?: RecentProject;
      window?: OpenWindowInfo;
    }
    const openCurrentButton: vscode.QuickInputButton = {
      iconPath: new vscode.ThemeIcon('window'),
      tooltip: this.t('host.projects.action.openCurrent'),
    };
    const removeButton: vscode.QuickInputButton = {
      iconPath: new vscode.ThemeIcon('close'),
      tooltip: this.t('host.projects.action.remove'),
    };
    const openWindows = await this.listOpenWindows();
    const openUris = new Set(
      openWindows
        .map((item) => item.uri)
        .filter((uri): uri is string => typeof uri === 'string' && uri.length > 0),
    );
    const projects = (await this.listRecentProjects())
      .filter((item) => !openUris.has(item.uri))
      .slice(0, RECENT_PROJECTS_LIMIT);
    const currentUri = this.currentProjectUri();
    const items: ProjectPickItem[] = [];

    if (openWindows.length > 0) {
      items.push({
        label: this.t('host.projects.pick.openWindowSection'),
        kind: vscode.QuickPickItemKind.Separator,
      });
      for (const info of openWindows) {
        const current = info.id === this.openWindows.selfId;
        const uri = info.uri ? vscode.Uri.parse(info.uri) : undefined;
        const target = uri ? uri.fsPath || uri.path || info.uri || '' : '';
        const label = info.name || this.t('host.projects.emptyWindow');
        items.push({
          label,
          description: [current ? this.t('host.projects.current') : '', target ? path.dirname(target) : '']
            .filter(Boolean)
            .join(' · '),
          ...(target ? { detail: target } : {}),
          iconPath: new vscode.ThemeIcon(
            current
              ? 'folder-active'
              : info.kind === 'workspace'
                ? 'window'
                : info.kind === 'folder'
                  ? 'folder'
                  : 'window',
          ),
          window: info,
        });
      }
    }

    if (projects.length > 0) {
      items.push({
        label: this.t('host.projects.pick.recentSection'),
        kind: vscode.QuickPickItemKind.Separator,
      });
      for (const project of projects) {
        const uri = vscode.Uri.parse(project.uri);
        const target = uri.fsPath || uri.path || project.uri;
        const current = project.uri === currentUri;
        items.push({
          label: project.name,
          description: [current ? this.t('host.projects.current') : '', path.dirname(target)]
            .filter(Boolean)
            .join(' · '),
          detail: target,
          iconPath: new vscode.ThemeIcon(
            current ? 'folder-active' : project.kind === 'workspace' ? 'window' : 'folder',
          ),
          buttons: [openCurrentButton, removeButton],
          project,
        });
      }
    }

    if (items.length === 0) {
      items.push({
        label: this.t('host.projects.emptyRecent'),
        iconPath: new vscode.ThemeIcon('info'),
      });
    }

    const quickPick = vscode.window.createQuickPick<ProjectPickItem>();
    quickPick.placeholder = this.t('host.projects.pick.placeholder');
    quickPick.matchOnDescription = true;
    quickPick.matchOnDetail = true;
    quickPick.items = items;
    const choice = await new Promise<{
      window?: OpenWindowInfo;
      project?: RecentProject;
      forceNewWindow?: boolean;
      remove?: RecentProject;
    }>((resolve) => {
      let settled = false;
      const settle = (value: {
        window?: OpenWindowInfo;
        project?: RecentProject;
        forceNewWindow?: boolean;
        remove?: RecentProject;
      }) => {
        if (!settled) {
          settled = true;
          resolve(value);
        }
      };
      quickPick.onDidAccept(() => {
        const selected = quickPick.selectedItems[0];
        if (selected?.window) {
          settle({ window: selected.window });
        } else if (selected?.project) {
          settle({ project: selected.project, forceNewWindow: true });
        } else {
          settle({});
        }
        quickPick.hide();
      });
      quickPick.onDidTriggerItemButton((event) => {
        const project = event.item.project;
        if (!project) {
          return;
        }
        if (event.button === openCurrentButton) {
          settle({ project, forceNewWindow: false });
        } else if (event.button === removeButton) {
          settle({ remove: project });
        }
        quickPick.hide();
      });
      quickPick.onDidHide(() => settle({}));
      quickPick.show();
    });
    quickPick.dispose();
    if (choice.window) {
      await this.focusOpenWindow(choice.window);
    } else if (choice.remove) {
      await this.removeRecentProject(choice.remove.uri);
    } else if (choice.project) {
      await this.openProject(choice.project, choice.forceNewWindow !== false);
    }
  }

  private extractQuickRoot(arg: unknown): string | undefined {
    if (typeof arg === 'string') {
      return arg;
    }
    if (arg && typeof arg === 'object') {
      const record = arg as {
        root?: unknown;
        rootUri?: { fsPath?: unknown };
        repository?: { rootUri?: { fsPath?: unknown } };
      };
      if (typeof record.root === 'string') {
        return record.root;
      }
      if (record.rootUri && typeof record.rootUri.fsPath === 'string') {
        return record.rootUri.fsPath;
      }
      if (
        record.repository?.rootUri &&
        typeof record.repository.rootUri.fsPath === 'string'
      ) {
        return record.repository.rootUri.fsPath;
      }
    }
    return undefined;
  }

  private async quickSnapshot(arg?: unknown): Promise<RepoSnapshot | undefined> {
    const root = this.extractQuickRoot(arg);
    if (root) {
      const direct = this.manager.getSnapshot(root);
      if (direct) {
        return direct;
      }
      try {
        const real = await fs.realpath(root);
        const resolved = this.manager.getSnapshot(real);
        if (resolved) {
          return resolved;
        }
      } catch {
        // Fall back to the active repository below.
      }
    }
    return this.activeGitViewSnapshot();
  }

  private reportQuickOutcome(outcome: GitOperationOutcome): void {
    if (outcome.canceled) {
      return;
    }
    if (outcome.error) {
      void vscode.window.showErrorMessage(outcome.error);
      return;
    }
    if (outcome.warning) {
      void vscode.window.showWarningMessage(outcome.warning);
      return;
    }
    if (outcome.successMessage) {
      void vscode.window.showInformationMessage(outcome.successMessage);
    }
  }

  private async runQuickRemote(kind: QuickActionKind, arg?: unknown): Promise<void> {
    if (!this.requireTrusted()) {
      return;
    }
    if (this.quickBusy) {
      void vscode.window.showInformationMessage(this.t('gitview.tip.busy'));
      return;
    }
    const snapshot = await this.quickSnapshot(arg);
    if (!snapshot) {
      void vscode.window.showErrorMessage(this.t('host.noRepo'));
      return;
    }
    this.setQuickActionBusy(kind);
    try {
      let outcome: GitOperationOutcome;
      if (kind === 'fetch') {
        outcome = await this.gitViewFetch(snapshot.root);
      } else if (kind === 'pull') {
        outcome = await this.gitViewPull(snapshot.root);
      } else {
        outcome = await this.gitViewPush(snapshot.root);
      }
      this.reportQuickOutcome(outcome);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      void vscode.window.showErrorMessage(message);
    } finally {
      this.setQuickActionBusy(null);
    }
  }

  async commandQuickFetch(arg?: unknown): Promise<void> {
    await this.runQuickRemote('fetch', arg);
  }

  async commandQuickPull(arg?: unknown): Promise<void> {
    await this.runQuickRemote('pull', arg);
  }

  async commandQuickPush(arg?: unknown): Promise<void> {
    await this.runQuickRemote('push', arg);
  }

  async commandQuickCommit(arg?: unknown): Promise<void> {
    if (!this.requireTrusted()) {
      return;
    }
    const snapshot = await this.quickSnapshot(arg);
    if (!snapshot) {
      void vscode.window.showErrorMessage(this.t('host.noRepo'));
      return;
    }
    this.selectGitViewRepo(snapshot.root);
    await this.focusGitView();
    this.gitViewProvider.focusComposer();
  }

  selectGitViewRepo(root: string): void {
    if (this.manager.getSnapshot(root)) {
      this.gitViewRepoRoot = root;
      this.gitViewProvider.update();
      this.historyViewProvider.update();
      this.branchesViewProvider.update();
      this.updateGitWidget();
    }
  }

  async setGitViewPullStrategy(strategy: ProtocolPullStrategy): Promise<void> {
    if (!isPullStrategy(strategy)) {
      return;
    }
    await vscode.workspace
      .getConfiguration('gitRebased')
      .update('pullStrategy', strategy, vscode.ConfigurationTarget.Global);
    this.gitViewProvider.update();
    this.updateGitWidget();
  }

  private localizeGitOperationError(error: unknown, fallbackKey: MessageKey): string {
    if (error instanceof OperationError) {
      switch (error.code) {
        case 'EMPTY_MESSAGE':
          return this.t('host.gitview.error.emptyMessage');
        case 'NO_CHANGES':
          return this.t('host.gitview.error.noChanges');
        case 'UNRESOLVED_CONFLICTS':
          return this.t('host.gitview.error.conflicts');
        case 'DETACHED_HEAD':
          return this.t('host.gitview.error.detachedHead');
        case 'NO_REMOTE':
          return this.t('host.gitview.error.noRemote');
      }
    }
    const message = error instanceof Error ? error.message : String(error);
    return this.t(fallbackKey, { message });
  }

  private requireSnapshot(root?: string): RepoSnapshot | undefined {
    return root ? this.manager.getSnapshot(root) : this.activeGitViewSnapshot();
  }

  async gitViewFetch(root?: string): Promise<GitOperationOutcome> {
    if (!this.requireTrusted()) {
      return { ok: false };
    }
    const snapshot = this.requireSnapshot(root);
    if (!snapshot) {
      return { ok: false, error: this.t('host.noRepo') };
    }
    try {
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: this.t('host.gitview.progress.fetching'),
          cancellable: false,
        },
        () => fetchAllRemotes(snapshot.root),
      );
      await this.manager.refresh('action');
      return { ok: true, successMessage: this.t('host.gitview.toast.fetched') };
    } catch (error) {
      return { ok: false, error: this.localizeGitOperationError(error, 'host.gitview.error.fetch') };
    }
  }

  async gitViewPull(root?: string, strategy?: PullStrategy): Promise<GitOperationOutcome> {
    if (!this.requireTrusted()) {
      return { ok: false };
    }
    const snapshot = this.requireSnapshot(root);
    if (!snapshot) {
      return { ok: false, error: this.t('host.noRepo') };
    }
    const effective = isPullStrategy(strategy) ? strategy : this.pullStrategySetting();
    try {
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: this.t('host.gitview.progress.pulling'),
          cancellable: false,
        },
        () => pullChanges(snapshot.root, effective),
      );
      await this.manager.refresh('action');
      return { ok: true, successMessage: this.t('host.gitview.toast.pulled') };
    } catch (error) {
      await this.manager.refresh('action');
      const after = this.manager.getSnapshot(snapshot.root);
      if (after && after.unresolved.length > 0) {
        return { ok: false, error: this.t('host.gitview.error.pullConflicts') };
      }
      return { ok: false, error: this.localizeGitOperationError(error, 'host.gitview.error.pull') };
    }
  }

  async gitViewPush(root?: string): Promise<GitOperationOutcome> {
    if (!this.requireTrusted()) {
      return { ok: false };
    }
    const snapshot = this.requireSnapshot(root);
    if (!snapshot) {
      return { ok: false, error: this.t('host.noRepo') };
    }
    try {
      const result = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: this.t('host.gitview.progress.pushing'),
          cancellable: false,
        },
        () => pushChanges(snapshot.root),
      );
      await this.manager.refresh('action');
      const successMessage =
        result.setUpstream && result.remote
          ? this.t('host.gitview.toast.pushedSetUpstream', {
              branch: result.branch,
              remote: result.remote,
            })
          : this.t('host.gitview.toast.pushed');
      return { ok: true, successMessage };
    } catch (error) {
      return { ok: false, error: this.localizeGitOperationError(error, 'host.gitview.error.push') };
    }
  }

  async gitViewCommit(
    root: string | undefined,
    message: string,
    amend: boolean,
    paths: string[],
    push: boolean,
  ): Promise<GitOperationOutcome> {
    if (!this.requireTrusted()) {
      return { ok: false };
    }
    const snapshot = this.requireSnapshot(root);
    if (!snapshot) {
      return { ok: false, error: this.t('host.noRepo') };
    }
    if (snapshot.unresolved.length > 0) {
      return { ok: false, error: this.t('host.gitview.error.conflicts') };
    }
    if (!message.trim()) {
      return { ok: false, error: this.t('host.gitview.error.emptyMessage') };
    }
    if (amend && !snapshot.worktree.hasHead) {
      return { ok: false, error: this.t('host.gitview.error.nothingToAmend') };
    }
    const operationActive = snapshot.inspection.operation.kind !== 'none';
    // Pass the requested paths through without intersecting with the cached
    // snapshot: commitChanges re-reads the worktree, so edits made since the
    // last refresh are still included.
    const selectedPaths = operationActive
      ? snapshot.worktree.files
          .filter((file) => file.status !== 'conflicted')
          .map((file) => file.path)
      : [...new Set(paths)];
    if (!amend && selectedPaths.length === 0) {
      return { ok: false, error: this.t('host.gitview.error.noChanges') };
    }

    let commitResult;
    try {
      commitResult = await commitChanges(snapshot.root, {
        message,
        amend,
        paths: selectedPaths,
        forceAll: operationActive,
      });
    } catch (error) {
      await this.manager.refresh('action');
      return {
        ok: false,
        error: this.localizeGitOperationError(error, 'host.gitview.error.commit'),
      };
    }

    this.recordRecentMessage(snapshot.root, message.trim());
    await this.manager.refresh('action');

    if (!push) {
      return {
        ok: true,
        successMessage: this.t('host.gitview.toast.committed', { hash: commitResult.shortHash }),
        clearDraft: true,
      };
    }

    try {
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: this.t('host.gitview.progress.pushing'),
          cancellable: false,
        },
        () => pushChanges(snapshot.root),
      );
      await this.manager.refresh('action');
      return {
        ok: true,
        successMessage: this.t('host.gitview.toast.committedAndPushed', {
          hash: commitResult.shortHash,
        }),
        clearDraft: true,
      };
    } catch (error) {
      const pushError = this.localizeGitOperationError(error, 'host.gitview.error.push');
      return {
        ok: true,
        warning: this.t('host.gitview.toast.committedPushFailed', {
          hash: commitResult.shortHash,
          message: pushError,
        }),
        clearDraft: true,
      };
    }
  }

  async gitViewContinue(root?: string): Promise<GitOperationOutcome> {
    const snapshot = this.requireSnapshot(root);
    if (!snapshot) {
      return { ok: false, error: this.t('host.noRepo') };
    }
    if (snapshot.unresolved.length > 0) {
      return { ok: false, error: this.t('host.gitview.error.conflicts') };
    }
    await this.finishOperation(snapshot.root, 'command');
    return { ok: true };
  }

  async gitViewRollback(root: string, paths: string[]): Promise<void> {
    if (!this.requireTrusted()) {
      return;
    }
    const snapshot = this.manager.getSnapshot(root);
    if (!snapshot || paths.length === 0) {
      return;
    }
    const targets = [...new Set(paths)].filter((relPath) =>
      snapshot.worktree.files.some((file) => file.path === relPath && file.status !== 'conflicted'),
    );
    if (targets.length === 0) {
      return;
    }
    const confirmLabel = this.t('host.gitview.rollback.confirm.button');
    const confirmMessage =
      targets.length === 1
        ? this.t('host.gitview.rollback.confirm.one', { path: targets[0] })
        : this.t('host.gitview.rollback.confirm.other', { count: targets.length });
    const choice = await vscode.window.showWarningMessage(
      confirmMessage,
      { modal: true },
      confirmLabel,
    );
    if (choice !== confirmLabel) {
      return;
    }
    try {
      await rollbackPaths(snapshot.root, targets);
      await this.manager.refresh('action');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      void vscode.window.showErrorMessage(
        this.t('host.gitview.error.rollback', { message }),
      );
    }
  }

  async gitViewAbort(root?: string): Promise<void> {
    const snapshot = this.requireSnapshot(root);
    if (!snapshot) {
      return;
    }
    await this.abortOperation(snapshot.root, 'command');
  }

  async gitViewShowDiff(root: string, relPath: string): Promise<void> {
    const snapshot = this.manager.getSnapshot(root);
    if (!snapshot) {
      return;
    }
    try {
      const file = snapshot.worktree.files.find((item) => item.path === relPath);
      const oldPath = file?.origPath ?? relPath;
      let original: Buffer = Buffer.alloc(0);
      if (snapshot.worktree.hasHead) {
        const result = await runGitBuffer(root, ['show', `HEAD:${oldPath}`], {
          allowFailure: true,
        });
        if (result.code === 0) {
          original = result.stdout;
        }
      }
      let current: Buffer = Buffer.alloc(0);
      try {
        current = await fs.readFile(absolutePathFor(root, relPath));
      } catch {
        // Deleted file: compare against an empty buffer.
      }
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'git-rebased-diff-'));
      const ext = path.extname(relPath) || '.txt';
      const left = path.join(dir, `original${ext}`);
      const right = path.join(dir, `current${ext}`);
      await fs.writeFile(left, original);
      await fs.writeFile(right, current);
      const title = this.t('host.gitview.diff.title', { file: posixBaseName(relPath) });
      await vscode.commands.executeCommand(
        'vscode.diff',
        vscode.Uri.file(left),
        vscode.Uri.file(right),
        title,
        { preview: true },
      );
    } catch (error) {
      this.showError(error);
    }
  }
}

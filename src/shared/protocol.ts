import type { SavedMergeState } from '../core/mergeDocument';
import type { Locale } from './i18n';

export type OperationKind = 'merge' | 'rebase' | 'cherryPick' | 'revert' | 'am' | 'generic' | 'none';
export type SideName = 'left' | 'right';
export type FileStatusKind = 'modified' | 'added' | 'deleted';

export type OperationSummary =
  | { type: 'merge'; theirs: string; ours: string }
  | { type: 'rebase'; branch: string; onto: string }
  | { type: 'cherryPick'; commit: string; branch: string }
  | { type: 'revert'; commit: string; branch: string }
  | { type: 'am'; patch: string; branch: string }
  | { type: 'generic'; branch: string }
  | { type: 'none' };

export interface OperationInfo {
  kind: OperationKind;
  summary: OperationSummary;
  /** Label of the left ("Yours") revision, e.g. the current branch. */
  leftLabel: string;
  /** Label of the right ("Theirs") revision, e.g. the merged branch. */
  rightLabel: string;
  currentBranch: string;
  canAbort: boolean;
}

export interface ConflictFileInfo {
  path: string;
  absolutePath: string;
  name: string;
  directory: string;
  leftStatus: FileStatusKind;
  rightStatus: FileStatusKind;
  binary: boolean;
  totalConflicts: number;
  resolvedConflicts: number;
  hardConflicts: number;
  simpleConflicts: number;
  hasProgress: boolean;
  resolved: boolean;
  tracked: boolean;
}

export interface ConflictsState {
  operation: OperationInfo;
  unresolved: ConflictFileInfo[];
  resolved: ConflictFileInfo[];
  canResolveAllSimple: boolean;
  canFinish: boolean;
}

export interface RevisionInfo {
  label: string;
  /** Commit-ish usable with git blame/log. */
  ref?: string;
  commit?: string;
  author?: string;
  date?: string;
  subject?: string;
}

export interface MergeOptions {
  autoApplyNonConflicting: boolean;
  collapseUnchangedFragments: boolean;
  synchronizeScrolling: boolean;
  tabSize: number;
}

export interface MergeReviewInfo {
  commit: string;
  shortHash: string;
  subject: string;
  parents: string[];
}

export interface MergeInitState {
  locale: Locale;
  repoRoot: string;
  path: string;
  absolutePath: string;
  operation: OperationInfo;
  binary: boolean;
  leftText: string;
  rightText: string;
  baseText: string;
  leftInfo: RevisionInfo;
  rightInfo: RevisionInfo;
  leftStatus: FileStatusKind;
  rightStatus: FileStatusKind;
  totalConflicts: number;
  totalChanges: number;
  savedState?: SavedMergeState;
  options: MergeOptions;
  /** `review` is a read-only three-pane view of a historical merge commit file. */
  mode?: 'resolve' | 'review';
  review?: MergeReviewInfo;
}

export interface BlameInfo {
  line: number;
  commit: string;
  author: string;
  date: string;
  subject: string;
}

export interface Notice {
  level: 'info' | 'success' | 'warning' | 'error';
  message: string;
}

// ---------------------------------------------------------------------------
// Webview -> Host messages
// ---------------------------------------------------------------------------

export type ConflictsToHost =
  | { type: 'ready' }
  | { type: 'close' }
  | { type: 'resolveAllSimple' }
  | { type: 'acceptAndFinish' }
  | { type: 'abort' }
  | { type: 'refresh' }
  | { type: 'resolveManually'; path?: string }
  | { type: 'acceptSide'; path: string; side: SideName }
  | { type: 'revertResolution'; path: string }
  | { type: 'openFile'; path: string; reveal?: boolean }
  | { type: 'setLocaleHint'; locale: Locale };

export type MergeToHost =
  | { type: 'ready' }
  | {
      type: 'apply';
      resultLines: string[];
      savedState: SavedMergeState;
    }
  | { type: 'applyBinary'; side: SideName }
  | {
      type: 'save';
      resultLines: string[];
      savedState: SavedMergeState;
    }
  | { type: 'compareClipboard'; resultLines: string[] }
  | {
      type: 'blame';
      requestId: number;
      line: number;
      side: SideName;
    }
  | { type: 'close' };

// ---------------------------------------------------------------------------
// Host -> Webview messages
// ---------------------------------------------------------------------------

export type ConflictsToWebview =
  | { type: 'init'; locale: Locale; state: ConflictsState; showResolvedFiles: boolean }
  | { type: 'update'; state: ConflictsState }
  | { type: 'locale'; locale: Locale }
  | { type: 'notice'; notice: Notice };

export type MergeToWebview =
  | { type: 'init'; state: MergeInitState }
  | { type: 'locale'; locale: Locale }
  | { type: 'notice'; notice: Notice }
  | { type: 'blameResult'; requestId: number; info?: BlameInfo; error?: string };

// ---------------------------------------------------------------------------
// Git remotes management
// ---------------------------------------------------------------------------

export interface RemoteInfo {
  name: string;
  url: string;
  pushUrl?: string;
}

export interface RemoteRepoInfo {
  root: string;
  name: string;
  remotes: RemoteInfo[];
}

export interface RemotesState {
  repos: RemoteRepoInfo[];
}

export type RemoteStartAction =
  | { kind: 'add'; repoRoot: string }
  | { kind: 'edit'; repoRoot: string; name: string };

export type RemotesToHost =
  | { type: 'ready' }
  | { type: 'close' }
  | { type: 'checkUrl'; requestId: number; repoRoot: string; url: string }
  | {
      type: 'addRemote';
      requestId: number;
      repoRoot: string;
      name: string;
      url: string;
      fetch: boolean;
    }
  | {
      type: 'updateRemote';
      requestId: number;
      repoRoot: string;
      oldName: string;
      oldUrl: string;
      name: string;
      url: string;
      fetch: boolean;
    }
  | { type: 'removeRemote'; requestId: number; repoRoot: string; name: string }
  | { type: 'fetchRemote'; requestId: number; repoRoot: string; name: string };

export type RemotesToWebview =
  | { type: 'init'; locale: Locale; state: RemotesState }
  | { type: 'update'; state: RemotesState }
  | { type: 'locale'; locale: Locale }
  | { type: 'startAction'; action: RemoteStartAction }
  | { type: 'urlCheckResult'; requestId: number; ok: boolean; error?: string }
  | {
      type: 'operationResult';
      requestId: number;
      ok: boolean;
      error?: string;
      warning?: string;
      state?: RemotesState;
    }
  | { type: 'notice'; notice: Notice };

// ---------------------------------------------------------------------------
// Git sidebar view (one-click actions + commit tool window)
// ---------------------------------------------------------------------------

export type PullStrategy = 'merge' | 'rebase' | 'ff-only';
export type GitChangeStatus =
  | 'modified'
  | 'added'
  | 'deleted'
  | 'renamed'
  | 'conflicted'
  | 'untracked';

export interface GitViewFileInfo {
  path: string;
  absolutePath: string;
  name: string;
  directory: string;
  origPath?: string;
  status: GitChangeStatus;
  staged: boolean;
  hasUnstaged: boolean;
}

export interface GitViewRepoRef {
  root: string;
  name: string;
}

export interface GitViewLastCommit {
  shortHash: string;
  subject: string;
  message: string;
}

export interface GitViewActiveRepo {
  root: string;
  name: string;
  branch: string;
  detached: boolean;
  hasHead: boolean;
  upstream?: string;
  ahead: number;
  behind: number;
  operation: OperationInfo;
  files: GitViewFileInfo[];
  conflictCount: number;
  hasRemotes: boolean;
  lastCommit?: GitViewLastCommit;
  recentMessages: string[];
}

export interface GitViewState {
  repos: GitViewRepoRef[];
  activeRepoRoot?: string;
  active?: GitViewActiveRepo;
  pullStrategy: PullStrategy;
}

export type GitViewToHost =
  | { type: 'ready' }
  | { type: 'refresh' }
  | { type: 'selectRepo'; root: string }
  | { type: 'fetch'; repoRoot: string; requestId: number }
  | { type: 'pull'; repoRoot: string; requestId: number; strategy?: PullStrategy }
  | { type: 'push'; repoRoot: string; requestId: number }
  | {
      type: 'commit';
      repoRoot: string;
      requestId: number;
      message: string;
      amend: boolean;
      paths: string[];
      push: boolean;
    }
  | { type: 'continueOperation'; repoRoot: string; requestId: number }
  | { type: 'rollback'; repoRoot: string; paths: string[] }
  | { type: 'abortOperation'; repoRoot: string }
  | { type: 'showDiff'; repoRoot: string; path: string }
  | { type: 'openFile'; repoRoot: string; path: string }
  | { type: 'resolveFile'; repoRoot: string; path: string }
  | { type: 'resolveConflicts'; repoRoot: string }
  | { type: 'manageRemotes' }
  | { type: 'manageBranches'; repoRoot?: string }
  | { type: 'setPullStrategy'; strategy: PullStrategy };

// ---------------------------------------------------------------------------
// Git branches dialog
// ---------------------------------------------------------------------------

export interface LocalBranchInfo {
  name: string;
  current: boolean;
  upstream?: string;
  ahead: number;
  behind: number;
  gone: boolean;
  shortHash: string;
  subject: string;
  date: string;
}

export interface RemoteBranchInfo {
  remote: string;
  branch: string;
  displayName: string;
  ref: string;
  currentUpstream: boolean;
  localExists: boolean;
  shortHash: string;
  subject: string;
  date: string;
}

export type BranchCheckoutTarget =
  | { kind: 'local'; name: string }
  | { kind: 'remote'; remote: string; branch: string };

export type BranchCheckoutStrategy = 'direct' | 'smart' | 'force';

export interface BranchRepoState {
  root: string;
  name: string;
  detached: boolean;
  currentBranch: string;
  currentCommitShort?: string;
  operationKind: OperationKind;
  canAbort: boolean;
  local: LocalBranchInfo[];
  remote: RemoteBranchInfo[];
}

export interface BranchesState {
  repos: GitViewRepoRef[];
  activeRepoRoot?: string;
  active?: BranchRepoState;
}

export type BranchesToHost =
  | { type: 'ready' }
  | { type: 'refresh' }
  | { type: 'selectRepo'; root: string }
  | {
      type: 'checkout';
      requestId: number;
      repoRoot: string;
      target: BranchCheckoutTarget;
      strategy: BranchCheckoutStrategy;
    }
  | { type: 'resolveConflicts'; repoRoot: string };

export type BranchCheckoutStatus = 'ok' | 'conflict' | 'blocked' | 'error';

export type BranchesToWebview =
  | { type: 'init'; locale: Locale; state: BranchesState }
  | { type: 'update'; state: BranchesState }
  | { type: 'locale'; locale: Locale }
  | { type: 'notice'; notice: Notice }
  | { type: 'focusFilter' }
  | {
      type: 'checkoutResult';
      requestId: number;
      status: BranchCheckoutStatus;
      repoRoot: string;
      target: BranchCheckoutTarget;
      state: BranchesState;
      branch?: string;
      createdTracking?: boolean;
      successMessage?: string;
      conflicts?: string[];
      operation?: OperationKind;
      warning?: string;
      error?: string;
    };

// ---------------------------------------------------------------------------
// Git history view
// ---------------------------------------------------------------------------

export type HistoryFileStatus = 'modified' | 'added' | 'deleted' | 'renamed';

export interface HistoryCommitInfo {
  hash: string;
  shortHash: string;
  parents: string[];
  author: string;
  /** Additional authors parsed from Co-authored-by trailers. */
  coAuthors?: string[];
  date: string;
  subject: string;
  refs: string[];
}

export interface HistoryCommitFileInfo {
  path: string;
  name: string;
  directory: string;
  status: HistoryFileStatus;
  /** Previous path for renamed files. */
  oldPath?: string;
}

export interface HistoryActiveRepo {
  root: string;
  name: string;
  branch: string;
  detached: boolean;
  hasHead: boolean;
  commits: HistoryCommitInfo[];
  hasMore: boolean;
}

export interface HistoryState {
  repos: GitViewRepoRef[];
  activeRepoRoot?: string;
  active?: HistoryActiveRepo;
}

export type HistoryToHost =
  | { type: 'ready' }
  | { type: 'refresh' }
  | { type: 'selectRepo'; root: string }
  | { type: 'loadMore' }
  | { type: 'loadCommitFiles'; repoRoot: string; hash: string }
  | { type: 'copyText'; text: string; kind: 'hash' | 'message' }
  | { type: 'openMergeReview'; repoRoot: string; hash: string; path: string }
  | {
      type: 'openCommitDiff';
      repoRoot: string;
      hash: string;
      path: string;
      oldPath?: string;
      status: HistoryFileStatus;
    };

export type HistoryToWebview =
  | { type: 'init'; locale: Locale; state: HistoryState }
  | { type: 'update'; state: HistoryState }
  | { type: 'locale'; locale: Locale }
  | { type: 'scrollToTop' }
  | {
      type: 'commitFiles';
      repoRoot: string;
      hash: string;
      files?: HistoryCommitFileInfo[];
      error?: string;
    }
  | { type: 'notice'; notice: Notice };

export interface GitViewOperationResult {
  requestId: number;
  ok: boolean;
  canceled?: boolean;
  error?: string;
  warning?: string;
  successMessage?: string;
  clearDraft?: boolean;
  state: GitViewState;
}

export type GitViewToWebview =
  | { type: 'init'; locale: Locale; state: GitViewState }
  | { type: 'update'; state: GitViewState }
  | { type: 'locale'; locale: Locale }
  | { type: 'notice'; notice: Notice }
  | { type: 'focusComposer' }
  | ({ type: 'operationResult' } & GitViewOperationResult);

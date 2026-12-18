import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  abortOperation,
  absolutePathFor,
  acceptWholeSide,
  applyTextResolution,
  continueOperation,
  findRepoRoot,
  getRevisionInfo,
  inspectRepo,
  loadMergeInputs,
  mapStagesForKind,
  revertConflictResolution,
  saveWorkingResult,
  sortRemotes,
  statusForSide,
  type ConflictStages,
  type GitRemote,
  type MergeInputs,
  type RawStageEntry,
  type RepoInspection,
} from '../core/git';
import {
  addRemote as gitAddRemote,
  checkRemoteUrl as gitCheckRemoteUrl,
  describeRemoteError,
  fetchRemote as gitFetchRemote,
  removeRemote as gitRemoveRemote,
  renameRemote as gitRenameRemote,
  setRemoteUrl as gitSetRemoteUrl,
  type UrlCheckResult,
} from '../core/remotes';
import {
  applyChoices,
  autoMergeFile,
  buildBlocks,
  summarizeBlocks,
} from '../core/mergeEngine';
import type { SavedMergeState } from '../core/mergeDocument';
import { readWorktreeStatus, type WorktreeStatus } from '../core/worktree';
import { loadMergeReviewInputs } from '../core/history';
import type {
  ConflictFileInfo,
  ConflictsState,
  MergeInitState,
  OperationInfo,
  RemoteInfo,
  RemoteRepoInfo,
  RemotesState,
  RevisionInfo,
  SideName,
} from '../shared/protocol';
import { editorTabSize, getLocale, setting } from './locale';
import { TrackerStore, type TrackedFile } from './tracker';

export type RefreshReason = 'init' | 'watch' | 'action' | 'command' | 'config' | 'focus' | 'folders';

export interface RepoSnapshot {
  root: string;
  name: string;
  inspection: RepoInspection;
  worktree: WorktreeStatus;
  remotes: GitRemote[];
  unresolved: ConflictFileInfo[];
  resolved: ConflictFileInfo[];
  state: ConflictsState;
  signature: string;
}

export interface FinishResult {
  kindBefore: string;
  kindAfter: string;
  unresolvedAfter: number;
}

const RELEVANT_GIT_FILES = new Set([
  'index',
  'HEAD',
  'MERGE_HEAD',
  'MERGE_MSG',
  'MERGE_MODE',
  'CHERRY_PICK_HEAD',
  'REVERT_HEAD',
  'REBASE_HEAD',
  'ORIG_HEAD',
  'rebase-merge',
  'rebase-apply',
  'config',
  'FETCH_HEAD',
  'packed-refs',
  'refs',
]);

function stagesEqual(
  a: Partial<Record<1 | 2 | 3, RawStageEntry>>,
  b: Partial<Record<1 | 2 | 3, RawStageEntry>>,
): boolean {
  for (const stage of [1, 2, 3] as const) {
    if ((a[stage]?.hash ?? '') !== (b[stage]?.hash ?? '')) {
      return false;
    }
  }
  return true;
}

function baseName(relPath: string): string {
  const idx = relPath.lastIndexOf('/');
  return idx >= 0 ? relPath.slice(idx + 1) : relPath;
}

function dirName(relPath: string): string {
  const idx = relPath.lastIndexOf('/');
  return idx > 0 ? relPath.slice(0, idx) : '';
}

function computeTextMeta(inputs: MergeInputs): {
  total: number;
  hard: number;
  simple: number;
  changes: number;
} {
  const blocks = buildBlocks(inputs.baseLines, inputs.leftLines, inputs.rightLines);
  const summary = summarizeBlocks(blocks);
  return {
    total: Math.max(1, summary.conflicts),
    hard: blocks.filter((b) => b.type === 'conflict').length,
    simple: summary.simpleConflicts,
    changes: summary.changes,
  };
}

export class RepoManager {
  private readonly snapshots = new Map<string, RepoSnapshot>();
  private readonly watchers = new Map<string, { gitDir: string; watcher: fs.FSWatcher }>();
  private readonly listeners = new Set<(snapshots: RepoSnapshot[], reason: RefreshReason) => void>();
  private readonly tracker: TrackerStore;
  private refreshChain: Promise<void> = Promise.resolve();
  private watchTimer: NodeJS.Timeout | null = null;
  private disposed = false;

  constructor(context: vscode.ExtensionContext) {
    this.tracker = new TrackerStore(context.workspaceState);
  }

  dispose(): void {
    this.disposed = true;
    if (this.watchTimer) {
      clearTimeout(this.watchTimer);
      this.watchTimer = null;
    }
    for (const { watcher } of this.watchers.values()) {
      try {
        watcher.close();
      } catch {
        // ignore
      }
    }
    this.watchers.clear();
    this.listeners.clear();
  }

  onDidChange(listener: (snapshots: RepoSnapshot[], reason: RefreshReason) => void): vscode.Disposable {
    this.listeners.add(listener);
    return new vscode.Disposable(() => this.listeners.delete(listener));
  }

  getSnapshots(): RepoSnapshot[] {
    return [...this.snapshots.values()];
  }

  getSnapshot(root: string): RepoSnapshot | undefined {
    return this.snapshots.get(root);
  }

  getTracker(): TrackerStore {
    return this.tracker;
  }

  refresh(reason: RefreshReason = 'command'): Promise<void> {
    this.refreshChain = this.refreshChain
      .then(() => this.doRefresh(reason))
      .catch((error) => {
        console.error('[git-rebased] refresh failed:', error);
      });
    return this.refreshChain;
  }

  /** Repository containing the given file, based on the known snapshot roots. */
  snapshotForFile(fsPath: string): RepoSnapshot | undefined {
    let best: RepoSnapshot | undefined;
    for (const snapshot of this.snapshots.values()) {
      if (fsPath === snapshot.root || fsPath.startsWith(snapshot.root + path.sep)) {
        if (!best || snapshot.root.length > best.root.length) {
          best = snapshot;
        }
      }
    }
    return best;
  }

  /** Pick the repository the user is currently working in. */
  pickSnapshot(explicitRoot?: string): RepoSnapshot | undefined {
    if (explicitRoot) {
      const found = this.snapshots.get(explicitRoot);
      if (found) {
        return found;
      }
    }
    const activeFile = vscode.window.activeTextEditor?.document.uri.fsPath;
    if (activeFile) {
      const active = this.snapshotForFile(activeFile);
      if (active) {
        return active;
      }
    }
    const all = [...this.snapshots.values()];
    return (
      all.find((s) => s.unresolved.length > 0) ??
      all.find((s) => s.inspection.operation.kind !== 'none' || s.resolved.length > 0) ??
      all[0]
    );
  }

  private async discoverRoots(): Promise<string[]> {
    const candidates = new Set<string>();
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      candidates.add(folder.uri.fsPath);
    }
    const activeFile = vscode.window.activeTextEditor?.document.uri;
    if (activeFile && activeFile.scheme === 'file') {
      candidates.add(path.dirname(activeFile.fsPath));
    }
    for (const editor of vscode.window.visibleTextEditors) {
      if (editor.document.uri.scheme === 'file') {
        candidates.add(path.dirname(editor.document.uri.fsPath));
      }
    }
    const roots = new Set<string>();
    await Promise.all(
      [...candidates].map(async (cwd) => {
        const root = await findRepoRoot(cwd);
        if (root) {
          roots.add(root);
        }
      }),
    );
    return [...roots];
  }

  private async doRefresh(reason: RefreshReason): Promise<void> {
    if (this.disposed) {
      return;
    }
    if (!vscode.workspace.isTrusted) {
      this.snapshots.clear();
      this.closeAllWatchers();
      this.emit(reason);
      return;
    }
    const roots = await this.discoverRoots();
    const rootSet = new Set(roots);
    for (const known of [...this.snapshots.keys()]) {
      if (!rootSet.has(known)) {
        this.snapshots.delete(known);
        this.closeWatcher(known);
      }
    }
    for (const root of roots) {
      try {
        const inspectionStartedAt = Date.now();
        const [inspection, worktree] = await Promise.all([
          inspectRepo(root),
          readWorktreeStatus(root),
        ]);
        const snapshot = await this.buildSnapshot(root, inspection, worktree, inspectionStartedAt);
        this.snapshots.set(root, snapshot);
        this.ensureWatcher(root, inspection.gitDir);
      } catch (error) {
        // Transient Git errors (e.g. index.lock) should not discard the last good state.
        console.warn(`[git-rebased] failed to inspect ${root}:`, error);
      }
    }
    this.emit(reason);
  }

  private emit(reason: RefreshReason): void {
    const snapshots = [...this.snapshots.values()];
    for (const listener of this.listeners) {
      try {
        listener(snapshots, reason);
      } catch (error) {
        console.error('[git-rebased] listener error:', error);
      }
    }
  }

  private closeWatcher(root: string): void {
    const existing = this.watchers.get(root);
    if (existing) {
      try {
        existing.watcher.close();
      } catch {
        // ignore
      }
      this.watchers.delete(root);
    }
  }

  private closeAllWatchers(): void {
    for (const root of [...this.watchers.keys()]) {
      this.closeWatcher(root);
    }
  }

  private ensureWatcher(root: string, gitDir: string): void {
    const existing = this.watchers.get(root);
    if (existing && existing.gitDir === gitDir) {
      return;
    }
    this.closeWatcher(root);
    try {
      const watcher = fs.watch(gitDir, { persistent: false }, (_event, filename) => {
        const name = typeof filename === 'string' ? filename : '';
        if (name && !RELEVANT_GIT_FILES.has(name)) {
          return;
        }
        this.scheduleWatchRefresh();
      });
      watcher.on('error', () => {
        this.closeWatcher(root);
      });
      this.watchers.set(root, { gitDir, watcher });
    } catch (error) {
      console.warn(`[git-rebased] cannot watch ${gitDir}:`, error);
    }
  }

  private scheduleWatchRefresh(): void {
    if (this.watchTimer) {
      clearTimeout(this.watchTimer);
    }
    this.watchTimer = setTimeout(() => {
      this.watchTimer = null;
      void this.refresh('watch');
    }, 200);
  }

  private async buildSnapshot(
    root: string,
    inspection: RepoInspection,
    worktree: WorktreeStatus,
    inspectionStartedAt = 0,
  ): Promise<RepoSnapshot> {
    const unresolvedPaths = new Set(inspection.conflicts.map((c) => c.path));
    const kind = inspection.operation.kind;
    this.tracker.prune(root, unresolvedPaths, kind, inspectionStartedAt);
    const trackedFiles = this.tracker.getRepo(root);

    const unresolved = await Promise.all(
      inspection.conflicts.map(async (conflict) => {
        const tracked = trackedFiles[conflict.path];
        try {
          return await this.analyzeConflict(root, inspection, conflict, tracked);
        } catch (error) {
          console.warn(`[git-rebased] failed to analyze ${conflict.path}:`, error);
          return this.fallbackConflictInfo(root, inspection, conflict, tracked);
        }
      }),
    );

    const resolved: ConflictFileInfo[] = [];
    for (const [relPath, entry] of Object.entries(trackedFiles)) {
      if (!entry.resolved || unresolvedPaths.has(relPath)) {
        continue;
      }
      const mapped = mapStagesForKind(kind, entry.stages);
      resolved.push({
        path: relPath,
        absolutePath: absolutePathFor(root, relPath),
        name: baseName(relPath),
        directory: dirName(relPath),
        leftStatus: statusForSide(mapped.left, mapped.base),
        rightStatus: statusForSide(mapped.right, mapped.base),
        binary: entry.binary ?? false,
        totalConflicts: entry.totalConflicts,
        resolvedConflicts: entry.resolvedConflicts,
        hardConflicts: 0,
        simpleConflicts: 0,
        hasProgress: true,
        resolved: true,
        tracked: true,
      });
    }

    unresolved.sort((a, b) => a.path.localeCompare(b.path));
    resolved.sort((a, b) => a.path.localeCompare(b.path));

    let operation: OperationInfo = inspection.operation;
    if (operation.kind === 'none' && resolved.length > 0) {
      // Generic conflict resolutions (e.g. stash pop) stay listed after staging.
      operation = {
        ...operation,
        kind: 'generic',
        summary: { type: 'generic', branch: operation.currentBranch || operation.leftLabel },
        canAbort: false,
      };
    }

    const canResolveAllSimple = unresolved.some(
      (file) => !file.binary && file.hardConflicts === 0 && file.simpleConflicts > 0,
    );
    const canFinish =
      unresolved.length === 0 && (operation.kind !== 'none' || resolved.length > 0);

    const state: ConflictsState = {
      operation,
      unresolved,
      resolved,
      canResolveAllSimple,
      canFinish,
    };
    const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(root));
    const signature = `${inspection.signature}|${resolved.map((r) => r.path).join(',')}`;
    return {
      root,
      name: folder?.name ?? path.basename(root),
      inspection,
      worktree,
      remotes: inspection.remotes,
      unresolved,
      resolved,
      state,
      signature,
    };
  }

  private async analyzeConflict(
    root: string,
    inspection: RepoInspection,
    conflict: ConflictStages,
    tracked: TrackedFile | undefined,
  ): Promise<ConflictFileInfo> {
    const inputs = await loadMergeInputs(root, inspection, conflict);
    const base = {
      path: conflict.path,
      absolutePath: absolutePathFor(root, conflict.path),
      name: baseName(conflict.path),
      directory: dirName(conflict.path),
      leftStatus: inputs.leftStatus,
      rightStatus: inputs.rightStatus,
      binary: inputs.binary,
      resolved: false,
    };
    if (inputs.binary) {
      return {
        ...base,
        totalConflicts: 1,
        resolvedConflicts: 0,
        hardConflicts: 1,
        simpleConflicts: 0,
        hasProgress: false,
        tracked: false,
      };
    }
    const meta = computeTextMeta(inputs);
    const blocks = buildBlocks(inputs.baseLines, inputs.leftLines, inputs.rightLines);
    const summary = summarizeBlocks(blocks);
    let total = meta.total;
    let resolvedConflicts = 0;
    let hasProgress = false;
    if (
      tracked &&
      !tracked.resolved &&
      tracked.partial &&
      stagesEqual(tracked.stages, conflict.stages)
    ) {
      try {
        const savedBlocks = buildBlocks(inputs.baseLines, inputs.leftLines, inputs.rightLines);
        applyChoices(savedBlocks, tracked.partial.choices);
        const savedSummary = summarizeBlocks(savedBlocks);
        total = Math.max(total, summary.conflicts, tracked.totalConflicts || 0);
        resolvedConflicts = Math.min(total, savedSummary.resolvedConflicts);
        hasProgress = true;
      } catch {
        hasProgress = false;
      }
    }
    return {
      ...base,
      totalConflicts: total,
      resolvedConflicts,
      hardConflicts: meta.hard,
      simpleConflicts: meta.simple,
      hasProgress,
      tracked: hasProgress,
    };
  }

  private fallbackConflictInfo(
    root: string,
    inspection: RepoInspection,
    conflict: ConflictStages,
    tracked: TrackedFile | undefined,
  ): ConflictFileInfo {
    const mapped = mapStagesForKind(inspection.operation.kind, conflict.stages);
    return {
      path: conflict.path,
      absolutePath: absolutePathFor(root, conflict.path),
      name: baseName(conflict.path),
      directory: dirName(conflict.path),
      leftStatus: statusForSide(mapped.left, mapped.base),
      rightStatus: statusForSide(mapped.right, mapped.base),
      binary: false,
      totalConflicts: tracked?.totalConflicts ?? 1,
      resolvedConflicts: tracked?.resolvedConflicts ?? 0,
      hardConflicts: 1,
      simpleConflicts: 0,
      hasProgress: Boolean(tracked?.partial),
      resolved: false,
      tracked: Boolean(tracked?.partial),
    };
  }

  // -------------------------------------------------------------------------
  // Conflict actions
  // -------------------------------------------------------------------------

  async resolveWholeFile(root: string, relPath: string, side: SideName): Promise<void> {
    const inspection = await inspectRepo(root);
    const conflict = inspection.conflicts.find((c) => c.path === relPath);
    if (!conflict) {
      throw new Error('This file is no longer conflicted.');
    }
    const inputs = await loadMergeInputs(root, inspection, conflict);
    const total = inputs.binary ? 1 : computeTextMeta(inputs).total;
    await acceptWholeSide(root, inspection, conflict, side);
    this.tracker.setResolved(root, inspection.operation.kind, relPath, {
      stages: conflict.stages,
      totalConflicts: total,
      resolvedConflicts: total,
      resolution: side === 'left' ? 'yours' : 'theirs',
      binary: inputs.binary,
    });
    await this.refresh('action');
  }

  async revertResolution(root: string, relPath: string): Promise<void> {
    const entry = this.tracker.get(root, relPath);
    if (!entry || !entry.resolved) {
      throw new Error('There is no tracked resolution to revert.');
    }
    await revertConflictResolution(root, relPath, entry.stages);
    this.tracker.remove(root, relPath);
    await this.refresh('action');
  }

  async resolveAllSimple(root: string): Promise<number> {
    const inspection = await inspectRepo(root);
    let resolvedCount = 0;
    for (const conflict of inspection.conflicts) {
      const inputs = await loadMergeInputs(root, inspection, conflict);
      if (inputs.binary) {
        continue;
      }
      const merged = autoMergeFile(inputs.baseLines, inputs.leftLines, inputs.rightLines);
      if (!merged) {
        continue;
      }
      const mapped = mapStagesForKind(inspection.operation.kind, conflict.stages);
      const mode = mapped.left?.mode ?? mapped.right?.mode ?? mapped.base?.mode;
      await applyTextResolution(root, conflict.path, merged.lines, inputs.resultMeta, { mode });
      const total = Math.max(1, summarizeBlocks(merged.blocks).conflicts);
      this.tracker.setResolved(root, inspection.operation.kind, conflict.path, {
        stages: conflict.stages,
        totalConflicts: total,
        resolvedConflicts: total,
        resolution: 'simple',
        binary: false,
      });
      resolvedCount += 1;
    }
    await this.refresh('action');
    return resolvedCount;
  }

  async applyTextResult(root: string, relPath: string, resultLines: string[]): Promise<void> {
    const inspection = await inspectRepo(root);
    const conflict = inspection.conflicts.find((c) => c.path === relPath);
    if (!conflict) {
      throw new Error('This file is no longer conflicted.');
    }
    const inputs = await loadMergeInputs(root, inspection, conflict);
    if (inputs.binary) {
      throw new Error('Binary files cannot be applied as text.');
    }
    const meta = computeTextMeta(inputs);
    const mapped = mapStagesForKind(inspection.operation.kind, conflict.stages);
    const deleteFile = resultLines.length === 0 && (!mapped.left || !mapped.right);
    const mode = mapped.left?.mode ?? mapped.right?.mode ?? mapped.base?.mode;
    await applyTextResolution(root, relPath, resultLines, inputs.resultMeta, { deleteFile, mode });
    this.tracker.setResolved(root, inspection.operation.kind, relPath, {
      stages: conflict.stages,
      totalConflicts: meta.total,
      resolvedConflicts: meta.total,
      resolution: 'manual',
      binary: false,
    });
    await this.refresh('action');
  }

  async applyBinaryResult(root: string, relPath: string, side: SideName): Promise<void> {
    await this.resolveWholeFile(root, relPath, side);
  }

  async savePartial(
    root: string,
    relPath: string,
    resultLines: string[],
    savedState: SavedMergeState,
  ): Promise<void> {
    const inspection = await inspectRepo(root);
    const conflict = inspection.conflicts.find((c) => c.path === relPath);
    if (!conflict) {
      throw new Error('This file is no longer conflicted.');
    }
    const inputs = await loadMergeInputs(root, inspection, conflict);
    if (inputs.binary) {
      throw new Error('Binary files cannot save partial text.');
    }
    const mapped = mapStagesForKind(inspection.operation.kind, conflict.stages);
    const mode = mapped.left?.mode ?? mapped.right?.mode ?? mapped.base?.mode;
    await saveWorkingResult(root, relPath, resultLines, inputs.resultMeta, mode);

    let total = 1;
    let resolvedConflicts = 0;
    try {
      const blocks = buildBlocks(inputs.baseLines, inputs.leftLines, inputs.rightLines);
      applyChoices(blocks, savedState.choices);
      const summary = summarizeBlocks(blocks);
      total = Math.max(1, summary.conflicts);
      resolvedConflicts = summary.resolvedConflicts;
    } catch {
      // keep defaults
    }
    this.tracker.setPartial(root, inspection.operation.kind, relPath, {
      stages: conflict.stages,
      totalConflicts: total,
      resolvedConflicts,
      partial: savedState,
      binary: false,
    });
    await this.refresh('action');
  }

  async buildMergeInit(root: string, relPath: string): Promise<MergeInitState> {
    const inspection = await inspectRepo(root);
    const conflict = inspection.conflicts.find((c) => c.path === relPath);
    if (!conflict) {
      throw new Error('This file is no longer conflicted.');
    }
    const inputs = await loadMergeInputs(root, inspection, conflict);
    const meta = inputs.binary
      ? { total: 1, hard: 1, simple: 0, changes: 1 }
      : computeTextMeta(inputs);
    const entry = this.tracker.get(root, relPath);
    let savedState: SavedMergeState | undefined;
    if (
      entry &&
      !entry.resolved &&
      entry.partial &&
      stagesEqual(entry.stages, conflict.stages)
    ) {
      savedState = entry.partial;
    }

    const op = inspection.operation;
    const [leftInfo, rightInfo]: [RevisionInfo, RevisionInfo] = await Promise.all([
      getRevisionInfo(root, op.leftLabel, inspection.sideRefs.left),
      getRevisionInfo(root, op.rightLabel, inspection.sideRefs.right),
    ]);

    return {
      locale: getLocale(),
      repoRoot: root,
      path: relPath,
      absolutePath: absolutePathFor(root, relPath),
      operation: op,
      binary: inputs.binary,
      leftText: inputs.binary ? '' : inputs.leftLines.join('\n'),
      rightText: inputs.binary ? '' : inputs.rightLines.join('\n'),
      baseText: inputs.binary ? '' : inputs.baseLines.join('\n'),
      leftInfo,
      rightInfo,
      leftStatus: inputs.leftStatus,
      rightStatus: inputs.rightStatus,
      totalConflicts: meta.total,
      totalChanges: meta.changes,
      savedState,
      options: {
        autoApplyNonConflicting: setting('autoApplyNonConflicting', false),
        collapseUnchangedFragments: setting('collapseUnchangedFragments', true),
        synchronizeScrolling: setting('synchronizeScrolling', true),
        tabSize: editorTabSize(),
      },
    };
  }

  /** Build a read-only three-pane review state for a file handled by a merge commit. */
  async buildHistoryMergeReviewInit(
    root: string,
    commit: string,
    relPath: string,
  ): Promise<MergeInitState> {
    const inputs = await loadMergeReviewInputs(root, commit, relPath);
    return {
      locale: getLocale(),
      repoRoot: root,
      path: relPath,
      absolutePath: absolutePathFor(root, relPath),
      operation: {
        kind: 'merge',
        summary: {
          type: 'merge',
          theirs: inputs.rightInfo.label,
          ours: inputs.leftInfo.label,
        },
        leftLabel: inputs.leftInfo.label,
        rightLabel: inputs.rightInfo.label,
        currentBranch: '',
        canAbort: false,
      },
      binary: inputs.binary,
      leftText: inputs.binary ? '' : inputs.left.lines.join('\n'),
      rightText: inputs.binary ? '' : inputs.right.lines.join('\n'),
      baseText: inputs.binary ? '' : inputs.result.lines.join('\n'),
      leftInfo: inputs.leftInfo,
      rightInfo: inputs.rightInfo,
      leftStatus: inputs.left.exists ? 'modified' : 'deleted',
      rightStatus: inputs.right.exists ? 'modified' : 'deleted',
      totalConflicts: 0,
      totalChanges: 0,
      mode: 'review',
      review: {
        commit: inputs.summary.hash,
        shortHash: inputs.summary.shortHash,
        subject: inputs.summary.subject,
        parents: inputs.summary.parents,
      },
      options: {
        autoApplyNonConflicting: false,
        collapseUnchangedFragments: setting('collapseUnchangedFragments', true),
        synchronizeScrolling: setting('synchronizeScrolling', true),
        tabSize: editorTabSize(),
      },
    };
  }

  /** Complete the current Git operation after all conflicts were resolved. */
  async finish(root: string): Promise<FinishResult> {
    const inspection = await inspectRepo(root);
    if (inspection.conflicts.length > 0) {
      throw new Error('UNRESOLVED_CONFLICTS');
    }
    const kindBefore = inspection.operation.kind;
    if (kindBefore !== 'none') {
      await continueOperation(root, kindBefore);
    }
    this.tracker.clearRepo(root);
    await this.refresh('action');
    const after = this.snapshots.get(root);
    return {
      kindBefore,
      kindAfter: after?.inspection.operation.kind ?? 'none',
      unresolvedAfter: after?.unresolved.length ?? 0,
    };
  }

  async abort(root: string): Promise<void> {
    const inspection = await inspectRepo(root);
    if (!inspection.operation.canAbort) {
      throw new Error('No abortable operation is in progress.');
    }
    await abortOperation(root, inspection.operation.kind);
    this.tracker.clearRepo(root);
    await this.refresh('action');
  }

  // -------------------------------------------------------------------------
  // Git remotes
  // -------------------------------------------------------------------------

  /** State for the Git Remotes dialog and the Remotes tree view. */
  buildRemotesState(): RemotesState {
    const repos: RemoteRepoInfo[] = [...this.snapshots.values()]
      .map((snapshot) => ({
        root: snapshot.root,
        name: snapshot.name,
        remotes: sortRemotes(snapshot.inspection.remotes).map(
          (remote): RemoteInfo => ({
            name: remote.name,
            url: remote.url,
            ...(remote.pushUrl !== undefined ? { pushUrl: remote.pushUrl } : {}),
          }),
        ),
      }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.root.localeCompare(b.root));
    return { repos };
  }

  checkRemoteUrl(root: string, url: string): Promise<UrlCheckResult> {
    return gitCheckRemoteUrl(root, url);
  }

  async addRemote(
    root: string,
    name: string,
    url: string,
    fetch: boolean,
  ): Promise<{ warning?: string }> {
    await gitAddRemote(root, name, url);
    let warning: string | undefined;
    if (fetch) {
      try {
        await gitFetchRemote(root, name);
      } catch (error) {
        warning = describeRemoteError(error);
      }
    }
    await this.refresh('action');
    return warning ? { warning } : {};
  }

  async editRemote(
    root: string,
    oldName: string,
    oldUrl: string,
    newName: string,
    newUrl: string,
    fetch: boolean,
  ): Promise<{ warning?: string }> {
    if (newName === oldName && newUrl === oldUrl) {
      return {};
    }
    let renamed = false;
    if (newName !== oldName) {
      await gitRenameRemote(root, oldName, newName);
      renamed = true;
    }
    if (newUrl !== oldUrl) {
      try {
        await gitSetRemoteUrl(root, newName, newUrl);
      } catch (error) {
        if (renamed) {
          try {
            await gitRenameRemote(root, newName, oldName);
          } catch {
            // best-effort rollback
          }
        }
        throw error;
      }
    }
    let warning: string | undefined;
    if (fetch) {
      try {
        await gitFetchRemote(root, newName);
      } catch (error) {
        warning = describeRemoteError(error);
      }
    }
    await this.refresh('action');
    return warning ? { warning } : {};
  }

  async removeRemote(root: string, name: string): Promise<void> {
    await gitRemoveRemote(root, name);
    await this.refresh('action');
  }

  async fetchRemote(root: string, name: string): Promise<void> {
    await gitFetchRemote(root, name);
    await this.refresh('action');
  }
}

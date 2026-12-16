import type * as vscode from 'vscode';
import type { SavedMergeState } from '../core/mergeDocument';
import type { RawStageEntry } from '../core/git';
import type { OperationKind } from '../shared/protocol';

export type ResolutionKind = 'yours' | 'theirs' | 'manual' | 'simple';

export interface TrackedFile {
  stages: Partial<Record<1 | 2 | 3, RawStageEntry>>;
  totalConflicts: number;
  resolvedConflicts: number;
  resolved: boolean;
  resolution?: ResolutionKind;
  resolvedAt?: number;
  /** Saved partial merge state for an unresolved file (Save and Close). */
  partial?: SavedMergeState;
  binary?: boolean;
}

interface RepoTracker {
  operation?: OperationKind;
  files: Record<string, TrackedFile>;
}

const STORAGE_KEY = 'gitRebased.tracker.v2';

type TrackerData = Record<string, RepoTracker>;

/**
 * Persists per-repository conflict resolutions and partial merge sessions.
 * Stored in workspaceState so that resolved files stay listed in the Conflicts
 * dialog until the Git operation completes, even across window reloads.
 */
export class TrackerStore {
  private data: TrackerData = {};
  private readonly memento: vscode.Memento;

  constructor(memento: vscode.Memento) {
    this.memento = memento;
    const saved = memento.get<TrackerData>(STORAGE_KEY);
    if (saved && typeof saved === 'object') {
      this.data = saved;
    }
  }

  get(root: string, relPath: string): TrackedFile | undefined {
    return this.data[root]?.files[relPath];
  }

  getRepo(root: string): Record<string, TrackedFile> {
    return this.data[root]?.files ?? {};
  }

  getOperation(root: string): OperationKind | undefined {
    return this.data[root]?.operation;
  }

  private repoFor(root: string): RepoTracker {
    let repo = this.data[root];
    if (!repo) {
      repo = { files: {} };
      this.data[root] = repo;
    }
    return repo;
  }

  setResolved(
    root: string,
    operation: OperationKind,
    relPath: string,
    entry: Omit<TrackedFile, 'resolved' | 'partial' | 'resolvedAt'>,
  ): void {
    const repo = this.repoFor(root);
    repo.operation = operation;
    repo.files[relPath] = {
      ...entry,
      resolved: true,
      resolvedAt: Date.now(),
      partial: undefined,
    };
    this.persist();
  }

  setPartial(
    root: string,
    operation: OperationKind,
    relPath: string,
    entry: {
      stages: Partial<Record<1 | 2 | 3, RawStageEntry>>;
      totalConflicts: number;
      resolvedConflicts: number;
      partial: SavedMergeState;
      binary?: boolean;
    },
  ): void {
    const repo = this.repoFor(root);
    repo.operation = operation;
    repo.files[relPath] = {
      ...entry,
      resolved: false,
      resolution: undefined,
      resolvedAt: undefined,
    };
    this.persist();
  }

  remove(root: string, relPath: string): void {
    const repo = this.data[root];
    if (repo && relPath in repo.files) {
      delete repo.files[relPath];
      if (Object.keys(repo.files).length === 0) {
        delete this.data[root];
      }
      this.persist();
    }
  }

  clearRepo(root: string): void {
    if (this.data[root]) {
      delete this.data[root];
      this.persist();
    }
  }

  /**
   * Reconcile tracked entries with the current Git state.
   * - A resolved entry that became unresolved again is dropped (e.g. next rebase commit).
   * - A partial entry that is no longer unresolved was staged externally: mark it resolved.
   * - When a real Git operation (merge/rebase/cherry-pick/revert/am) has ended, the
   *   tracker is cleared. Generic conflict resolutions (e.g. stash pop) stay listed
   *   until the user finishes or aborts them.
   * - `freshBefore` is the timestamp at which the Git inspection behind this prune
   *   started. Entries resolved at or after that moment may not be visible in a
   *   stale inspection, so they are kept instead of being dropped.
   */
  prune(
    root: string,
    unresolvedPaths: ReadonlySet<string>,
    currentKind: OperationKind,
    freshBefore = 0,
  ): boolean {
    const repo = this.data[root];
    if (!repo) {
      return false;
    }
    const trackedOp = repo.operation;
    const operationActive = currentKind !== 'none';

    if (unresolvedPaths.size === 0) {
      if (!operationActive) {
        if (!trackedOp || trackedOp !== 'generic') {
          // The merge/rebase/cherry-pick/revert finished outside the tool.
          delete this.data[root];
          this.persist();
          return true;
        }
      } else if (trackedOp && trackedOp !== currentKind) {
        // A different operation started; drop stale entries.
        delete this.data[root];
        this.persist();
        return true;
      }
    }

    let changed = false;
    for (const relPath of Object.keys(repo.files)) {
      const entry = repo.files[relPath];
      const unresolved = unresolvedPaths.has(relPath);
      if (unresolved) {
        if (entry.resolved) {
          if (entry.resolvedAt !== undefined && entry.resolvedAt >= freshBefore && freshBefore > 0) {
            // The Git inspection that produced `unresolvedPaths` started before
            // this resolution completed, so it may simply be stale.
            continue;
          }
          delete repo.files[relPath];
          changed = true;
        }
      } else if (!entry.resolved) {
        entry.resolved = true;
        entry.resolvedConflicts = entry.totalConflicts;
        entry.resolution = 'manual';
        entry.resolvedAt = Date.now();
        entry.partial = undefined;
        changed = true;
      }
    }
    if (changed) {
      if (Object.keys(repo.files).length === 0) {
        delete this.data[root];
      }
      this.persist();
    }
    return changed;
  }

  private persist(): void {
    void this.memento.update(STORAGE_KEY, this.data);
  }
}

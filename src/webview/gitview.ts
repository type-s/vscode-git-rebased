import './styles/base.css';
import './styles/gitview.css';
import {
  createTranslator,
  translateCount,
  type Locale,
  type MessageKey,
  type Translator,
} from '../shared/i18n';
import type {
  GitChangeStatus,
  GitViewActiveRepo,
  GitViewFileInfo,
  GitViewState,
  GitViewToHost,
  GitViewToWebview,
  PullStrategy,
} from '../shared/protocol';
import { formatOperationSummary } from '../shared/summary';
import {
  buildChangeTree,
  collectTreeFiles,
  type ChangeTreeFolder,
  type ChangeTreeNode,
} from '../core/changeTree';
import {
  buildMenu,
  button,
  clear,
  closePopover,
  h,
  icon,
  iconButton,
  isPopoverOpen,
  onHostMessage,
  openPopover,
  postToHost,
  showToast,
  vscodeApi,
  type MenuEntry,
} from './common';
import { type IconName } from './icons';

type GitViewDisplayMode = 'flat' | 'tree';
type ChangeGroupKey = 'conflicts' | 'changes' | 'unversioned';

interface Draft {
  message: string;
  amend: boolean;
  unchecked: Set<string>;
  selectedPath: string | null;
  collapsedChanges: boolean;
  collapsedUnversioned: boolean;
  collapsedDirs: Set<string>;
  amendBackup: string;
}

interface StoredDraft {
  message: string;
  amend: boolean;
  unchecked: string[];
  selectedPath: string | null;
  collapsedChanges: boolean;
  collapsedUnversioned: boolean;
  collapsedDirs?: string[];
  amendBackup?: string;
}

interface StoredState {
  drafts?: Record<string, StoredDraft>;
  viewMode?: GitViewDisplayMode;
}

interface FolderCheckbox {
  checked: boolean;
  indeterminate: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}

interface TreeRenderOptions {
  groupKey: ChangeGroupKey;
  kind: 'conflict' | 'file';
  active: GitViewActiveRepo;
  draft: Draft;
  pending: PendingOperation | null;
  locked: boolean;
}

type PendingKind = 'fetch' | 'pull' | 'push' | 'commit' | 'continue';

interface PendingOperation {
  requestId: number;
  kind: PendingKind;
  repoRoot: string;
}

interface FocusTarget {
  id: string;
  start?: number | null;
  end?: number | null;
}

const FILE_ICONS: Record<GitChangeStatus, IconName> = {
  modified: 'file-modified',
  added: 'file-added',
  deleted: 'file-deleted',
  renamed: 'file-renamed',
  conflicted: 'file-conflicted',
  untracked: 'file-untracked',
};

function defaultDraft(): Draft {
  return {
    message: '',
    amend: false,
    unchecked: new Set<string>(),
    selectedPath: null,
    collapsedChanges: false,
    collapsedUnversioned: false,
    collapsedDirs: new Set<string>(),
    amendBackup: '',
  };
}

function spinner(className = 'spinner'): HTMLSpanElement {
  const node = h('span', className);
  node.setAttribute('aria-hidden', 'true');
  return node;
}

function checkboxId(prefix: string, value: string): string {
  return `${prefix}-${value.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
}

class GitViewApp {
  private root!: HTMLElement;
  private locale: Locale = 'en';
  private t: Translator = createTranslator('en');
  private state: GitViewState | null = null;
  private initialized = false;
  private drafts: Record<string, Draft> = {};
  private draftsLoaded = false;
  private pending: PendingOperation | null = null;
  private pendingFocus: FocusTarget | null = null;
  private viewMode: GitViewDisplayMode = 'flat';
  private lastRenderedRoot: string | null = null;
  private lastRenderedViewMode: GitViewDisplayMode | null = null;
  private seq = 0;

  start(): void {
    this.root = document.getElementById('root') as HTMLElement;
    onHostMessage<GitViewToWebview>((message) => this.onHostMessage(message));
    window.addEventListener('keydown', (event) => this.onKeyDown(event));
    postToHost({ type: 'ready' });
  }

  // -------------------------------------------------------------------------
  // Translations, drafts and helpers
  // -------------------------------------------------------------------------

  private tr(key: MessageKey, params?: Record<string, string | number>): string {
    return this.t(key, params);
  }

  private tc(base: string, count: number): string {
    return translateCount(this.locale, base, count);
  }

  private strategyName(strategy: PullStrategy): string {
    return this.tr(`gitview.strategy.${strategy}` as MessageKey);
  }

  private loadDraftsIfNeeded(): void {
    if (this.draftsLoaded) {
      return;
    }
    this.draftsLoaded = true;
    const saved = vscodeApi().getState<StoredState>();
    if (!saved || typeof saved !== 'object') {
      return;
    }
    if (saved.viewMode === 'tree' || saved.viewMode === 'flat') {
      this.viewMode = saved.viewMode;
    }
    if (!saved.drafts || typeof saved.drafts !== 'object') {
      return;
    }
    for (const [root, stored] of Object.entries(saved.drafts)) {
      if (!stored || typeof stored !== 'object') continue;
      this.drafts[root] = {
        message: typeof stored.message === 'string' ? stored.message : '',
        amend: Boolean(stored.amend),
        unchecked: new Set(Array.isArray(stored.unchecked) ? stored.unchecked : []),
        selectedPath: typeof stored.selectedPath === 'string' ? stored.selectedPath : null,
        collapsedChanges: Boolean(stored.collapsedChanges),
        collapsedUnversioned: Boolean(stored.collapsedUnversioned),
        collapsedDirs: new Set(
          Array.isArray(stored.collapsedDirs)
            ? stored.collapsedDirs.filter((value): value is string => typeof value === 'string')
            : [],
        ),
        amendBackup: typeof stored.amendBackup === 'string' ? stored.amendBackup : '',
      };
    }
  }

  private saveState(): void {
    const out: Record<string, StoredDraft> = {};
    for (const [root, draft] of Object.entries(this.drafts)) {
      out[root] = {
        message: draft.message,
        amend: draft.amend,
        unchecked: [...draft.unchecked],
        selectedPath: draft.selectedPath,
        collapsedChanges: draft.collapsedChanges,
        collapsedUnversioned: draft.collapsedUnversioned,
        collapsedDirs: [...draft.collapsedDirs],
        amendBackup: draft.amendBackup,
      };
    }
    vscodeApi().setState({ drafts: out, viewMode: this.viewMode });
  }

  private draftFor(root: string): Draft {
    let draft = this.drafts[root];
    if (!draft) {
      draft = defaultDraft();
      this.drafts[root] = draft;
    }
    return draft;
  }

  private pruneDrafts(): void {
    const active = this.state?.active;
    if (!active) {
      return;
    }
    const draft = this.draftFor(active.root);
    const files = new Map(active.files.map((file) => [file.path, file]));
    for (const path of [...draft.unchecked]) {
      const file = files.get(path);
      if (!file || file.status === 'conflicted') {
        draft.unchecked.delete(path);
      }
    }
    if (draft.selectedPath) {
      const file = files.get(draft.selectedPath);
      if (!file || file.status === 'conflicted') {
        draft.selectedPath = null;
      }
    }
    if (!active.hasHead) {
      draft.amend = false;
    }
  }

  private lockSelection(active: GitViewActiveRepo): boolean {
    return active.operation.kind !== 'none';
  }

  private committable(active: GitViewActiveRepo): GitViewFileInfo[] {
    return active.files.filter((file) => file.status !== 'conflicted');
  }

  private checkedFiles(active: GitViewActiveRepo, draft: Draft): GitViewFileInfo[] {
    const committable = this.committable(active);
    if (this.lockSelection(active)) {
      return committable;
    }
    return committable.filter((file) => !draft.unchecked.has(file.path));
  }

  private activeContext(): { state: GitViewState; active: GitViewActiveRepo; draft: Draft } | null {
    if (!this.initialized || !this.state || !this.state.active) {
      return null;
    }
    return {
      state: this.state,
      active: this.state.active,
      draft: this.draftFor(this.state.active.root),
    };
  }

  // -------------------------------------------------------------------------
  // Host messages
  // -------------------------------------------------------------------------

  private onHostMessage(message: GitViewToWebview): void {
    switch (message.type) {
      case 'init':
        this.locale = message.locale;
        this.t = createTranslator(message.locale);
        this.state = message.state;
        this.initialized = true;
        this.loadDraftsIfNeeded();
        this.pruneDrafts();
        this.render();
        break;
      case 'update':
        this.state = message.state;
        this.pruneDrafts();
        this.render();
        break;
      case 'locale':
        if (this.locale !== message.locale) {
          this.locale = message.locale;
          this.t = createTranslator(message.locale);
          this.render();
        }
        break;
      case 'notice':
        showToast(message.notice.level, message.notice.message);
        break;
      case 'focusComposer':
        this.focusComposer();
        break;
      case 'operationResult':
        this.handleOperationResult(message);
        break;
    }
  }

  private focusComposer(): void {
    const message = document.getElementById('gv-message') as HTMLTextAreaElement | null;
    if (!message || message.disabled) {
      return;
    }
    message.scrollIntoView({ block: 'nearest' });
    message.focus({ preventScroll: true });
    const end = message.value.length;
    try {
      message.setSelectionRange(end, end);
    } catch {
      // ignore
    }
  }

  private handleOperationResult(
    message: Extract<GitViewToWebview, { type: 'operationResult' }>,
  ): void {
    this.state = message.state;
    const pending = this.pending;
    if (pending && pending.requestId === message.requestId) {
      this.pending = null;
      if (message.clearDraft) {
        const draft = this.drafts[pending.repoRoot];
        if (draft) {
          draft.message = '';
          draft.amend = false;
          draft.amendBackup = '';
          draft.unchecked.clear();
          draft.selectedPath = null;
          this.saveState();
        }
      }
      if (!message.canceled) {
        if (message.error) {
          showToast('error', message.error);
        } else if (message.warning) {
          showToast('warning', message.warning);
        } else if (message.successMessage) {
          showToast('success', message.successMessage);
        }
      }
    }
    this.pruneDrafts();
    this.render();
  }

  private startPending(
    kind: PendingKind,
    repoRoot: string,
    send: (requestId: number) => void,
  ): void {
    if (this.pending) {
      return;
    }
    this.seq += 1;
    this.pending = { requestId: this.seq, kind, repoRoot };
    this.render();
    send(this.seq);
  }

  // -------------------------------------------------------------------------
  // Focus handling
  // -------------------------------------------------------------------------

  private captureFocus(): FocusTarget | null {
    const active = document.activeElement;
    if (active instanceof HTMLTextAreaElement && active.id) {
      return { id: active.id, start: active.selectionStart, end: active.selectionEnd };
    }
    if (active instanceof HTMLInputElement && active.id) {
      return { id: active.id };
    }
    return null;
  }

  private restoreFocus(target: FocusTarget | null): void {
    if (!target) {
      return;
    }
    const element = document.getElementById(target.id);
    if (!(element instanceof HTMLElement)) {
      return;
    }
    if ((element as HTMLButtonElement | HTMLTextAreaElement).disabled) {
      return;
    }
    element.focus({ preventScroll: true });
    if (
      element instanceof HTMLTextAreaElement &&
      target.start !== undefined &&
      target.start !== null &&
      target.end !== undefined &&
      target.end !== null
    ) {
      try {
        element.setSelectionRange(target.start, target.end);
      } catch {
        // ignore
      }
    }
  }

  // -------------------------------------------------------------------------
  // Rendering
  // -------------------------------------------------------------------------

  private render(): void {
    closePopover();
    const pendingFocus = this.pendingFocus;
    const previous = pendingFocus ? null : this.captureFocus();
    this.pendingFocus = null;
    const previousTree = document.getElementById('gv-tree');
    const nextRoot = this.state?.active?.root ?? null;
    const preserveScroll =
      previousTree !== null &&
      this.lastRenderedRoot === nextRoot &&
      this.lastRenderedViewMode === this.viewMode;
    const treeScrollTop = preserveScroll ? previousTree.scrollTop : 0;

    clear(this.root);
    const app = h('div', 'app gitview-app');
    const ctx = this.activeContext();
    if (!ctx) {
      this.lastRenderedRoot = null;
      this.lastRenderedViewMode = null;
      app.append(this.buildNoRepo());
      this.root.append(app);
      return;
    }
    const { state, active, draft } = ctx;
    const pending = this.pending;

    app.append(this.buildHeader(state, active, pending));
    const main = h('div', 'gv-main');
    const conflictBanner = this.buildConflictBanner(active, pending);
    if (conflictBanner) main.append(conflictBanner);
    const opBanner = this.buildOperationBanner(active, pending);
    if (opBanner) main.append(opBanner);
    main.append(this.buildQuickBar(state, active, pending));
    main.append(this.buildChangesSection(active, draft, pending));
    app.append(main);
    app.append(this.buildComposer(active, draft, pending));
    this.root.append(app);
    this.lastRenderedRoot = active.root;
    this.lastRenderedViewMode = this.viewMode;
    const nextTree = document.getElementById('gv-tree');
    if (nextTree && treeScrollTop > 0) {
      nextTree.scrollTop = treeScrollTop;
    }
    this.updateCommitButtons();
    this.restoreFocus(pendingFocus ?? previous);
  }

  private buildNoRepo(): HTMLElement {
    const wrap = h('div', 'gv-empty-full');
    wrap.append(icon('branch', 'gv-empty-icon'));
    wrap.append(h('div', 'gv-empty-title', this.tr('gitview.changes.noRepo')));
    wrap.append(h('div', 'gv-empty-hint', this.tr('gitview.changes.noRepoHint')));
    return wrap;
  }

  private buildHeader(
    state: GitViewState,
    active: GitViewActiveRepo,
    pending: PendingOperation | null,
  ): HTMLElement {
    const header = h('div', 'gv-header');
    const row1 = h('div', 'gv-header-row');
    if (state.repos.length > 1) {
      const repoBtn = h('button', 'gv-repo-btn');
      repoBtn.type = 'button';
      repoBtn.id = 'gv-repo-btn';
      repoBtn.title = this.tr('gitview.repo.switch');
      repoBtn.append(h('span', 'gv-repo-name', active.name), icon('chevron-down', 'gv-chevron-sm'));
      repoBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        this.openRepoMenu(repoBtn, state);
      });
      row1.append(repoBtn);
    } else {
      row1.append(h('span', 'gv-repo-name', active.name));
    }
    row1.append(h('div', 'spacer'));
    const branchPill = h('button', 'gv-branch-pill');
    branchPill.type = 'button';
    branchPill.id = 'gv-branch-btn';
    const branchLabel = active.detached ? this.tr('gitview.branch.detached') : active.branch;
    branchPill.title = `${branchLabel} — ${this.tr('gitview.tip.branches')}`;
    branchPill.append(icon('branch'));
    branchPill.append(h('span', 'gv-branch-name', branchLabel));
    branchPill.addEventListener('click', (event) => {
      event.stopPropagation();
      postToHost({ type: 'manageBranches', repoRoot: active.root });
    });
    row1.append(branchPill);
    header.append(row1);

    const row2 = h('div', 'gv-tracking-row');
    const upstream = h(
      'span',
      `gv-upstream${active.upstream ? '' : ' none'}`,
      active.upstream ?? this.tr('gitview.upstream.none'),
    );
    if (active.upstream) {
      upstream.title = active.upstream;
    }
    row2.append(upstream);
    if (!active.detached && active.upstream) {
      if (active.behind > 0) {
        const chip = h('span', 'gv-track-chip behind');
        chip.title = this.tr('gitview.tracking.behind', { count: active.behind });
        chip.append(icon('arrow-down'), h('span', '', String(active.behind)));
        row2.append(chip);
      }
      if (active.ahead > 0) {
        const chip = h('span', 'gv-track-chip ahead');
        chip.title = this.tr('gitview.tracking.ahead', { count: active.ahead });
        chip.append(icon('arrow-up'), h('span', '', String(active.ahead)));
        row2.append(chip);
      }
    }
    row2.append(h('div', 'spacer'));
    if (pending) {
      row2.append(spinner('spinner gv-header-spinner'));
      row2.append(h('span', 'gv-busy-text', this.tr(`gitview.busy.${pending.kind}` as MessageKey)));
    }
    header.append(row2);
    return header;
  }

  private buildConflictBanner(
    active: GitViewActiveRepo,
    pending: PendingOperation | null,
  ): HTMLElement | null {
    if (active.conflictCount <= 0) {
      return null;
    }
    const banner = h('div', 'gv-banner gv-conflict-banner');
    banner.append(icon('warning', 'gv-banner-icon'));
    banner.append(
      h('span', 'gv-banner-text', this.tr('gitview.banner.conflicts', { count: active.conflictCount })),
    );
    const resolve = h('button', 'gv-banner-btn primary');
    resolve.type = 'button';
    resolve.id = 'gv-resolve-conflicts';
    resolve.textContent = this.tr('gitview.banner.resolve');
    resolve.disabled = Boolean(pending);
    resolve.addEventListener('click', (event) => {
      event.stopPropagation();
      postToHost({ type: 'resolveConflicts', repoRoot: active.root });
    });
    banner.append(resolve);
    return banner;
  }

  private buildOperationBanner(
    active: GitViewActiveRepo,
    pending: PendingOperation | null,
  ): HTMLElement | null {
    if (active.operation.kind === 'none') {
      return null;
    }
    const banner = h('div', 'gv-banner gv-op-banner');
    banner.append(icon('merge', 'gv-banner-icon'));
    const summary = formatOperationSummary(this.locale, active.operation.summary);
    banner.append(h('span', 'gv-banner-text', summary || active.operation.kind));
    if (active.conflictCount === 0) {
      const cont = h('button', 'gv-banner-btn primary');
      cont.type = 'button';
      cont.id = 'gv-continue';
      cont.textContent = this.tr('gitview.banner.continue');
      cont.disabled = Boolean(pending);
      cont.addEventListener('click', (event) => {
        event.stopPropagation();
        this.startPending('continue', active.root, (requestId) =>
          postToHost({ type: 'continueOperation', repoRoot: active.root, requestId }),
        );
      });
      banner.append(cont);
    }
    if (active.operation.canAbort) {
      const abort = h('button', 'gv-banner-btn');
      abort.type = 'button';
      abort.id = 'gv-abort';
      abort.textContent = this.tr('gitview.banner.abort');
      abort.disabled = Boolean(pending);
      abort.addEventListener('click', (event) => {
        event.stopPropagation();
        postToHost({ type: 'abortOperation', repoRoot: active.root });
      });
      banner.append(abort);
    }
    return banner;
  }

  private buildQuickBar(
    state: GitViewState,
    active: GitViewActiveRepo,
    pending: PendingOperation | null,
  ): HTMLElement {
    const bar = h('div', 'gv-quickbar');
    const busy = Boolean(pending);
    const noRemotesTip = this.tr('gitview.tip.noRemotes');
    const noUpstreamTip = this.tr('gitview.tip.noUpstream');

    const addQuick = (
      id: string,
      iconName: IconName,
      labelKey: MessageKey,
      title: string,
      disabled: boolean,
      onClick: () => void,
    ) => {
      const btn = h('button', 'gv-quick-btn');
      btn.type = 'button';
      btn.id = id;
      btn.title = title;
      btn.disabled = disabled;
      btn.append(icon(iconName), h('span', 'gv-quick-label', this.tr(labelKey)));
      btn.addEventListener('click', (event) => {
        event.stopPropagation();
        onClick();
      });
      bar.append(btn);
    };

    addQuick(
      'gv-fetch',
      'sync',
      'gitview.action.fetch',
      active.hasRemotes ? this.tr('gitview.tip.fetch') : noRemotesTip,
      busy || !active.hasRemotes,
      () =>
        this.startPending('fetch', active.root, (requestId) =>
          postToHost({ type: 'fetch', repoRoot: active.root, requestId }),
        ),
    );
    const pullDisabled = busy || !active.upstream || active.detached;
    addQuick(
      'gv-pull',
      'arrow-down',
      'gitview.action.pull',
      !active.upstream || active.detached
        ? noUpstreamTip
        : this.tr('gitview.tip.pull', { strategy: this.strategyName(state.pullStrategy) }),
      pullDisabled,
      () =>
        this.startPending('pull', active.root, (requestId) =>
          postToHost({
            type: 'pull',
            repoRoot: active.root,
            requestId,
            strategy: state.pullStrategy,
          }),
        ),
    );
    const pushDisabled = busy || !active.hasRemotes || active.detached;
    addQuick(
      'gv-push',
      'arrow-up',
      'gitview.action.push',
      !active.hasRemotes
        ? noRemotesTip
        : active.detached
          ? this.tr('gitview.branch.detached')
          : this.tr('gitview.tip.push'),
      pushDisabled,
      () =>
        this.startPending('push', active.root, (requestId) =>
          postToHost({ type: 'push', repoRoot: active.root, requestId }),
        ),
    );
    addQuick(
      'gv-remotes',
      'cloud',
      'gitview.action.remotes',
      this.tr('gitview.tip.remotes'),
      busy,
      () => postToHost({ type: 'manageRemotes' }),
    );
    return bar;
  }

  private makeCheckbox(
    id: string | null,
    checked: boolean,
    indeterminate: boolean,
    disabled: boolean,
    onChange: (checked: boolean) => void,
  ): HTMLInputElement {
    const box = h('input', 'gv-check');
    box.type = 'checkbox';
    if (id) {
      box.id = id;
    }
    box.checked = checked;
    box.indeterminate = indeterminate;
    box.disabled = disabled;
    box.addEventListener('click', (event) => {
      event.stopPropagation();
    });
    box.addEventListener('change', () => onChange(box.checked));
    return box;
  }

  private buildChangesSection(
    active: GitViewActiveRepo,
    draft: Draft,
    pending: PendingOperation | null,
  ): HTMLElement {
    const section = h('div', 'gv-changes-section');
    const toolbar = h('div', 'gv-changes-toolbar');
    const selectedFile = draft.selectedPath
      ? active.files.find((file) => file.path === draft.selectedPath)
      : undefined;
    const canUseFile = Boolean(
      selectedFile && selectedFile.status !== 'conflicted' && !pending,
    );

    const addTool = (
      id: string,
      iconName: IconName,
      title: string,
      disabled: boolean,
      onClick: () => void,
    ) => {
      const btn = iconButton(iconName, title, (event) => {
        event.stopPropagation();
        if (!btn.disabled) onClick();
      });
      btn.id = id;
      btn.disabled = disabled;
      toolbar.append(btn);
    };

    addTool('gv-refresh', 'sync', this.tr('gitview.toolbar.refresh'), Boolean(pending), () =>
      postToHost({ type: 'refresh' }),
    );
    addTool(
      'gv-rollback',
      'revert',
      canUseFile ? this.tr('gitview.toolbar.rollback') : this.tr('gitview.tip.selectFile'),
      !canUseFile,
      () => {
        if (selectedFile) {
          postToHost({ type: 'rollback', repoRoot: active.root, paths: [selectedFile.path] });
        }
      },
    );
    addTool(
      'gv-diff',
      'eye',
      canUseFile ? this.tr('gitview.toolbar.diff') : this.tr('gitview.tip.selectFile'),
      !canUseFile,
      () => {
        if (selectedFile) {
          postToHost({ type: 'showDiff', repoRoot: active.root, path: selectedFile.path });
        }
      },
    );
    toolbar.append(h('span', 'gv-toolbar-sep'));
    const viewToggle = h('div', 'gv-view-toggle');
    const addModeButton = (
      mode: GitViewDisplayMode,
      iconName: IconName,
      tipKey: MessageKey,
      labelKey: MessageKey,
      id: string,
    ) => {
      const btn = iconButton(iconName, this.tr(tipKey), () => this.setViewMode(mode));
      btn.id = id;
      btn.setAttribute('aria-label', this.tr(labelKey));
      const active = this.viewMode === mode;
      btn.classList.toggle('toggle-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      viewToggle.append(btn);
    };
    addModeButton('flat', 'list', 'gitview.tip.viewFlat', 'gitview.view.flat', 'gv-view-flat');
    addModeButton('tree', 'tree', 'gitview.tip.viewTree', 'gitview.view.tree', 'gv-view-tree');
    toolbar.append(viewToggle);
    addTool('gv-expand', 'expand', this.tr('gitview.toolbar.expand'), false, () => {
      draft.collapsedChanges = false;
      draft.collapsedUnversioned = false;
      draft.collapsedDirs.clear();
      this.saveState();
      this.render();
    });
    addTool('gv-collapse', 'collapse', this.tr('gitview.toolbar.collapse'), false, () => {
      draft.collapsedChanges = true;
      draft.collapsedUnversioned = true;
      this.saveState();
      this.render();
    });
    section.append(toolbar);

    const tree = h('div', 'gv-tree');
    tree.id = 'gv-tree';
    const conflictFiles = active.files.filter((file) => file.status === 'conflicted');
    const trackedFiles = active.files.filter(
      (file) => file.status !== 'conflicted' && file.status !== 'untracked',
    );
    const untrackedFiles = active.files.filter((file) => file.status === 'untracked');
    const changesTotal = conflictFiles.length + trackedFiles.length;

    if (changesTotal === 0 && untrackedFiles.length === 0) {
      const empty = h('div', 'gv-empty');
      empty.append(icon('success', 'gv-empty-icon success'));
      empty.append(h('div', 'gv-empty-title', this.tr('gitview.changes.empty')));
      empty.append(h('div', 'gv-empty-hint', this.tr('gitview.changes.emptyHint')));
      tree.append(empty);
    } else {
      const locked = this.lockSelection(active);
      const lockedDisabled = locked || Boolean(pending);
      if (changesTotal > 0) {
        const checkedTracked = trackedFiles.filter((file) => !draft.unchecked.has(file.path));
        const allChecked =
          locked || (trackedFiles.length > 0 && checkedTracked.length === trackedFiles.length);
        const someChecked = !locked && checkedTracked.length > 0 && checkedTracked.length < trackedFiles.length;
        tree.append(
          this.buildGroupHeader({
            id: 'gv-group-changes',
            label: this.tr('gitview.changes.title'),
            count: changesTotal,
            collapsed: draft.collapsedChanges,
            showCheckbox: trackedFiles.length > 0,
            checked: allChecked,
            indeterminate: someChecked,
            checkboxDisabled: lockedDisabled,
            onToggleCollapse: () => {
              draft.collapsedChanges = !draft.collapsedChanges;
              this.saveState();
              this.render();
            },
            onToggleCheck: (checked) => {
              if (locked) return;
              if (checked) {
                for (const file of trackedFiles) draft.unchecked.delete(file.path);
              } else {
                for (const file of trackedFiles) draft.unchecked.add(file.path);
              }
              this.saveState();
              this.render();
            },
          }),
        );
        if (!draft.collapsedChanges) {
          if (conflictFiles.length > 0) {
            const sub = h('div', 'gv-subgroup-row');
            sub.id = 'gv-merge-conflicts-row';
            sub.append(icon('warning', 'gv-sub-icon'));
            sub.append(h('span', 'gv-sub-title', this.tr('gitview.changes.mergeConflicts')));
            const link = h('button', 'gv-link');
            link.type = 'button';
            link.id = 'gv-resolve-link';
            link.textContent = this.tr('gitview.changes.resolve');
            link.disabled = Boolean(pending);
            link.addEventListener('click', (event) => {
              event.stopPropagation();
              postToHost({ type: 'resolveConflicts', repoRoot: active.root });
            });
            sub.append(link);
            tree.append(sub);
            this.appendFileNodes(tree, conflictFiles, {
              groupKey: 'conflicts',
              kind: 'conflict',
              active,
              draft,
              pending,
              locked,
            });
          }
          this.appendFileNodes(tree, trackedFiles, {
            groupKey: 'changes',
            kind: 'file',
            active,
            draft,
            pending,
            locked,
          });
        }
      }
      if (untrackedFiles.length > 0) {
        const checkedUntracked = untrackedFiles.filter((file) => !draft.unchecked.has(file.path));
        const allChecked =
          locked || checkedUntracked.length === untrackedFiles.length;
        const someChecked =
          !locked && checkedUntracked.length > 0 && checkedUntracked.length < untrackedFiles.length;
        tree.append(
          this.buildGroupHeader({
            id: 'gv-group-unversioned',
            label: this.tr('gitview.changes.unversioned'),
            count: untrackedFiles.length,
            collapsed: draft.collapsedUnversioned,
            showCheckbox: true,
            checked: allChecked,
            indeterminate: someChecked,
            checkboxDisabled: lockedDisabled,
            onToggleCollapse: () => {
              draft.collapsedUnversioned = !draft.collapsedUnversioned;
              this.saveState();
              this.render();
            },
            onToggleCheck: (checked) => {
              if (locked) return;
              if (checked) {
                for (const file of untrackedFiles) draft.unchecked.delete(file.path);
              } else {
                for (const file of untrackedFiles) draft.unchecked.add(file.path);
              }
              this.saveState();
              this.render();
            },
          }),
        );
        if (!draft.collapsedUnversioned) {
          this.appendFileNodes(tree, untrackedFiles, {
            groupKey: 'unversioned',
            kind: 'file',
            active,
            draft,
            pending,
            locked,
          });
        }
      }
    }
    section.append(tree);
    return section;
  }

  private setViewMode(mode: GitViewDisplayMode): void {
    if (this.viewMode === mode) {
      return;
    }
    this.viewMode = mode;
    this.saveState();
    this.render();
  }

  private appendFileNodes(
    container: HTMLElement,
    files: GitViewFileInfo[],
    options: TreeRenderOptions,
  ): void {
    if (this.viewMode === 'flat') {
      for (const file of files) {
        container.append(
          options.kind === 'conflict'
            ? this.buildConflictRow(file, options.active, options.pending)
            : this.buildFileRow(file, options.active, options.draft, options.pending),
        );
      }
      return;
    }
    this.appendTreeNodes(container, buildChangeTree(files), 0, options);
  }

  private appendTreeNodes(
    container: HTMLElement,
    nodes: ChangeTreeNode<GitViewFileInfo>[],
    depth: number,
    options: TreeRenderOptions,
  ): void {
    for (const node of nodes) {
      if (node.kind === 'file') {
        container.append(
          options.kind === 'conflict'
            ? this.buildConflictRow(node.file, options.active, options.pending, depth)
            : this.buildFileRow(node.file, options.active, options.draft, options.pending, depth),
        );
        continue;
      }
      const collapseKey = `${options.groupKey}:${node.path}`;
      const collapsed = options.draft.collapsedDirs.has(collapseKey);
      let checkbox: FolderCheckbox | null = null;
      if (options.kind === 'file') {
        const filesUnder = collectTreeFiles(node);
        const checkedCount = filesUnder.filter(
          (file) => !options.draft.unchecked.has(file.path),
        ).length;
        checkbox = {
          checked:
            options.locked || (filesUnder.length > 0 && checkedCount === filesUnder.length),
          indeterminate:
            !options.locked && checkedCount > 0 && checkedCount < filesUnder.length,
          disabled: options.locked || Boolean(options.pending),
          onChange: (checked) => {
            if (options.locked) return;
            for (const file of filesUnder) {
              if (checked) {
                options.draft.unchecked.delete(file.path);
              } else {
                options.draft.unchecked.add(file.path);
              }
            }
            this.saveState();
            this.render();
          },
        };
      }
      container.append(
        this.buildFolderRow(node, {
          groupKey: options.groupKey,
          depth,
          collapsed,
          checkbox,
          onToggle: () => {
            if (collapsed) {
              options.draft.collapsedDirs.delete(collapseKey);
            } else {
              options.draft.collapsedDirs.add(collapseKey);
            }
            this.saveState();
            this.render();
          },
        }),
      );
      if (!collapsed) {
        this.appendTreeNodes(container, node.children, depth + 1, options);
      }
    }
  }

  private buildFolderRow(
    folder: ChangeTreeFolder<GitViewFileInfo>,
    options: {
      groupKey: ChangeGroupKey;
      depth: number;
      collapsed: boolean;
      checkbox: FolderCheckbox | null;
      onToggle: () => void;
    },
  ): HTMLElement {
    const row = h('div', `gv-row folder-row gv-tree-row${options.collapsed ? ' collapsed' : ''}`);
    row.dataset.dir = folder.path;
    row.dataset.group = options.groupKey;
    row.dataset.depth = String(options.depth);
    row.title = folder.path;
    row.style.setProperty('--gv-depth', String(options.depth));
    const chevron = h('button', 'gv-folder-chevron');
    chevron.type = 'button';
    chevron.setAttribute('aria-expanded', options.collapsed ? 'false' : 'true');
    chevron.setAttribute('aria-label', folder.name);
    chevron.append(icon(options.collapsed ? 'chevron-right' : 'chevron-down'));
    chevron.addEventListener('click', (event) => {
      event.stopPropagation();
      options.onToggle();
    });
    row.append(chevron);
    if (options.checkbox) {
      row.append(
        this.makeCheckbox(
          checkboxId(`gv-check-dir-${options.groupKey}`, folder.path),
          options.checkbox.checked,
          options.checkbox.indeterminate,
          options.checkbox.disabled,
          options.checkbox.onChange,
        ),
      );
    }
    row.append(icon('folder', 'gv-folder-icon'));
    row.append(h('span', 'gv-folder-name', folder.name));
    row.addEventListener('click', (event) => {
      event.stopPropagation();
      options.onToggle();
    });
    return row;
  }

  private buildGroupHeader(options: {
    id: string;
    label: string;
    count: number;
    collapsed: boolean;
    showCheckbox: boolean;
    checked: boolean;
    indeterminate: boolean;
    checkboxDisabled: boolean;
    onToggleCollapse: () => void;
    onToggleCheck: (checked: boolean) => void;
  }): HTMLElement {
    const row = h('div', 'gv-group-row');
    const chevronBtn = h('button', 'gv-group-chevron');
    chevronBtn.type = 'button';
    chevronBtn.setAttribute('aria-expanded', options.collapsed ? 'false' : 'true');
    chevronBtn.append(icon(options.collapsed ? 'chevron-right' : 'chevron-down'));
    chevronBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      options.onToggleCollapse();
    });
    row.append(chevronBtn);
    if (options.showCheckbox) {
      row.append(
        this.makeCheckbox(
          options.id,
          options.checked,
          options.indeterminate,
          options.checkboxDisabled,
          options.onToggleCheck,
        ),
      );
    } else {
      row.append(h('span', 'gv-check-spacer'));
    }
    const labelWrap = h('div', 'gv-group-label-wrap');
    const label = h('span', 'gv-group-label', options.label);
    labelWrap.append(label, h('span', 'gv-group-count', this.tc('gitview.count', options.count)));
    labelWrap.addEventListener('click', () => options.onToggleCollapse());
    row.append(labelWrap);
    return row;
  }

  private buildConflictRow(
    file: GitViewFileInfo,
    active: GitViewActiveRepo,
    pending: PendingOperation | null,
    depth?: number,
  ): HTMLElement {
    const tree = depth !== undefined;
    const row = h('div', `gv-row file-row conflict-row${tree ? ' gv-tree-row' : ''}`);
    row.dataset.path = file.path;
    row.dataset.status = 'conflicted';
    if (tree) {
      row.dataset.depth = String(depth);
      row.style.setProperty('--gv-depth', String(depth));
    }
    row.title = file.path;
    if (tree) {
      row.append(h('span', 'gv-tree-spacer'));
    }
    row.append(icon(FILE_ICONS.conflicted, 'gv-file-icon'));
    row.append(h('span', 'gv-file-name', file.name));
    if (!tree) {
      const directory = h('span', 'gv-file-dir', file.directory);
      directory.title = file.path;
      row.append(directory);
    }
    row.addEventListener('click', () => {
      if (pending) return;
      postToHost({ type: 'resolveFile', repoRoot: active.root, path: file.path });
    });
    row.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      if (pending) return;
      this.openConflictMenu(event.clientX, event.clientY, file, active);
    });
    return row;
  }

  private buildFileRow(
    file: GitViewFileInfo,
    active: GitViewActiveRepo,
    draft: Draft,
    pending: PendingOperation | null,
    depth?: number,
  ): HTMLElement {
    const selected = draft.selectedPath === file.path;
    const tree = depth !== undefined;
    const row = h(
      'div',
      `gv-row file-row${tree ? ' gv-tree-row' : ''}${selected ? ' selected' : ''}`,
    );
    row.dataset.path = file.path;
    row.dataset.status = file.status;
    if (tree) {
      row.dataset.depth = String(depth);
      row.style.setProperty('--gv-depth', String(depth));
    }
    row.title = file.origPath ? `${file.origPath} → ${file.path}` : file.path;
    const fullTitle = row.title;
    const locked = this.lockSelection(active) || Boolean(pending);
    const checked = locked ? true : !draft.unchecked.has(file.path);
    const box = this.makeCheckbox(
      checkboxId(`gv-check-${file.status}`, file.path),
      checked,
      false,
      locked,
      (value) => {
        if (value) {
          draft.unchecked.delete(file.path);
        } else {
          draft.unchecked.add(file.path);
        }
        draft.selectedPath = file.path;
        this.saveState();
        this.render();
      },
    );
    if (tree) {
      row.append(h('span', 'gv-tree-spacer'));
    }
    row.append(box);
    row.append(icon(FILE_ICONS[file.status], 'gv-file-icon'));
    row.append(h('span', 'gv-file-name', file.name));
    if (!tree) {
      const directory = h('span', 'gv-file-dir', file.directory);
      directory.title = fullTitle;
      row.append(directory);
    }
    row.addEventListener('click', (event) => {
      if (pending || event.detail > 1) return;
      draft.selectedPath = file.path;
      this.saveState();
      this.render();
      postToHost({ type: 'showDiff', repoRoot: active.root, path: file.path });
    });
    row.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      if (pending) return;
      draft.selectedPath = file.path;
      this.saveState();
      this.render();
      this.openFileMenu(event.clientX, event.clientY, file, active);
    });
    return row;
  }

  private openFileMenu(
    x: number,
    y: number,
    file: GitViewFileInfo,
    active: GitViewActiveRepo,
  ): void {
    const entries: MenuEntry[] = [
      {
        label: this.tr('gitview.menu.showDiff'),
        icon: 'eye',
        onClick: () => postToHost({ type: 'showDiff', repoRoot: active.root, path: file.path }),
      },
      {
        label: this.tr('gitview.menu.openFile'),
        icon: 'edit',
        onClick: () => postToHost({ type: 'openFile', repoRoot: active.root, path: file.path }),
      },
      'separator',
      {
        label: this.tr('gitview.menu.rollback'),
        icon: 'revert',
        danger: true,
        onClick: () =>
          postToHost({ type: 'rollback', repoRoot: active.root, paths: [file.path] }),
      },
    ];
    openPopover({ point: { x, y }, content: buildMenu(entries), className: 'context-menu' });
  }

  private openConflictMenu(
    x: number,
    y: number,
    file: GitViewFileInfo,
    active: GitViewActiveRepo,
  ): void {
    const entries: MenuEntry[] = [
      {
        label: this.tr('gitview.menu.resolveFile'),
        icon: 'edit',
        onClick: () => postToHost({ type: 'resolveFile', repoRoot: active.root, path: file.path }),
      },
      {
        label: this.tr('gitview.menu.resolveConflicts'),
        icon: 'warning',
        onClick: () =>
          postToHost({ type: 'resolveConflicts', repoRoot: active.root }),
      },
    ];
    openPopover({ point: { x, y }, content: buildMenu(entries), className: 'context-menu' });
  }

  private buildComposer(
    active: GitViewActiveRepo,
    draft: Draft,
    pending: PendingOperation | null,
  ): HTMLElement {
    const wrap = h('div', 'gv-composer');

    const amendRow = h('div', 'gv-amend-row');
    const amendLabel = h('label', 'gv-amend-label');
    amendLabel.htmlFor = 'gv-amend';
    amendLabel.title = active.lastCommit
      ? `${this.tr('gitview.amend.tip')} (${active.lastCommit.shortHash} ${active.lastCommit.subject})`
      : this.tr('gitview.amend.tip');
    const amendInput = h('input', 'gv-check');
    amendInput.type = 'checkbox';
    amendInput.id = 'gv-amend';
    amendInput.checked = draft.amend;
    amendInput.disabled = !active.hasHead || Boolean(pending);
    amendInput.addEventListener('change', () => {
      this.toggleAmend(draft, amendInput.checked, active);
    });
    amendLabel.append(amendInput, h('span', 'gv-amend-text', this.tr('gitview.amend')));
    amendRow.append(amendLabel);
    if (draft.amend && active.lastCommit) {
      const commitChip = h('span', 'gv-amend-hash', active.lastCommit.shortHash);
      commitChip.title = active.lastCommit.subject;
      amendRow.append(commitChip);
    }
    amendRow.append(h('div', 'spacer'));
    const historyBtn = iconButton('history', this.tr('gitview.history'), (event) => {
      event.stopPropagation();
      this.openHistoryMenu(historyBtn, draft, active);
    });
    historyBtn.id = 'gv-history';
    historyBtn.disabled = Boolean(pending);
    amendRow.append(historyBtn);
    wrap.append(amendRow);

    const message = h('textarea', 'gv-message');
    message.id = 'gv-message';
    message.placeholder = this.tr('gitview.message.placeholder');
    message.setAttribute('aria-label', this.tr('gitview.message.aria'));
    message.spellcheck = false;
    message.value = draft.message;
    message.disabled = Boolean(pending);
    message.addEventListener('input', () => {
      draft.message = message.value;
      this.saveState();
      this.updateCommitButtons();
      this.updateAmendState(active, draft, pending);
    });
    wrap.append(message);

    const footer = h('div', 'gv-footer');
    const commitBtn = button('btn-primary gv-commit-btn', this.tr('gitview.commit'), {
      id: 'gv-commit',
      onClick: () => this.doCommit(false),
    });
    const pushBtn = button(
      'btn-secondary gv-commit-push-btn',
      this.tr('gitview.commitAndPush'),
      {
        id: 'gv-commit-push',
        onClick: () => this.doCommit(true),
      },
    );
    const settingsBtn = iconButton('gear', this.tr('gitview.settings'), (event) => {
      event.stopPropagation();
      this.openSettingsMenu(settingsBtn);
    });
    settingsBtn.id = 'gv-settings';
    footer.append(commitBtn, pushBtn, h('div', 'spacer'), settingsBtn);
    wrap.append(footer);
    return wrap;
  }

  private updateAmendState(
    active: GitViewActiveRepo,
    draft: Draft,
    pending: PendingOperation | null,
  ): void {
    const amendInput = document.getElementById('gv-amend') as HTMLInputElement | null;
    if (amendInput) {
      amendInput.disabled = !active.hasHead || Boolean(pending);
    }
    void draft;
  }

  private toggleAmend(draft: Draft, checked: boolean, active: GitViewActiveRepo): void {
    if (checked) {
      draft.amend = true;
      draft.amendBackup = draft.message;
      if (active.lastCommit && draft.message.trim() === '') {
        draft.message = active.lastCommit.message;
      }
    } else {
      draft.amend = false;
      if (active.lastCommit && draft.message === active.lastCommit.message) {
        draft.message = draft.amendBackup;
      }
      draft.amendBackup = '';
    }
    this.saveState();
    this.pendingFocus = { id: 'gv-amend' };
    this.render();
  }

  private updateCommitButtons(): void {
    const ctx = this.activeContext();
    if (!ctx) {
      return;
    }
    const { active, draft } = ctx;
    const pending = this.pending;
    const commitBtn = document.getElementById('gv-commit') as HTMLButtonElement | null;
    const pushBtn = document.getElementById('gv-commit-push') as HTMLButtonElement | null;
    const hasMessage = draft.message.trim().length > 0;
    const checked = this.checkedFiles(active, draft);
    const hasChanges = draft.amend || checked.length > 0;
    let reason = '';
    if (pending) {
      reason = this.tr(`gitview.busy.${pending.kind}` as MessageKey);
    } else if (active.conflictCount > 0) {
      reason = this.tr('gitview.tip.conflictsBlock');
    } else if (!hasMessage || !hasChanges) {
      reason = this.tr('gitview.tip.commitDisabled');
    }
    const disabled = Boolean(pending) || active.conflictCount > 0 || !hasMessage || !hasChanges;
    if (commitBtn) {
      commitBtn.disabled = disabled;
      commitBtn.title = disabled ? reason : '';
    }
    if (pushBtn) {
      const pushDisabled = disabled || !active.hasRemotes;
      pushBtn.disabled = pushDisabled;
      if (pushDisabled) {
        pushBtn.title =
          !active.hasRemotes && !disabled ? this.tr('gitview.tip.noRemotes') : reason;
      } else {
        pushBtn.title = this.tr('gitview.commitAndPush.tip');
      }
    }
  }

  private doCommit(push: boolean): void {
    const ctx = this.activeContext();
    if (!ctx || this.pending) {
      return;
    }
    const { active, draft } = ctx;
    const paths = this.checkedFiles(active, draft).map((file) => file.path);
    const messageText = draft.message;
    const amend = draft.amend;
    this.startPending('commit', active.root, (requestId) =>
      postToHost({
        type: 'commit',
        repoRoot: active.root,
        requestId,
        message: messageText,
        amend,
        paths,
        push,
      }),
    );
  }

  // -------------------------------------------------------------------------
  // Popover menus
  // -------------------------------------------------------------------------

  private openRepoMenu(anchor: HTMLElement, state: GitViewState): void {
    const entries: MenuEntry[] = state.repos.map((repo) => ({
      label: repo.name,
      checked: state.activeRepoRoot === repo.root,
      onClick: () => postToHost({ type: 'selectRepo', root: repo.root }),
    }));
    openPopover({
      anchor,
      align: 'left',
      content: buildMenu(entries),
      className: 'repo-menu',
      minWidth: 200,
    });
  }

  private openHistoryMenu(anchor: HTMLElement, draft: Draft, active: GitViewActiveRepo): void {
    const messages = active.recentMessages;
    const entries: MenuEntry[] =
      messages.length === 0
        ? [{ label: this.tr('gitview.history.empty'), disabled: true }]
        : messages.map((message) => ({
            label: message.replace(/\s+/g, ' ').trim().slice(0, 90) || message,
            onClick: () => {
              draft.message = message;
              this.saveState();
              this.pendingFocus = { id: 'gv-message' };
              this.render();
            },
          }));
    openPopover({
      anchor,
      align: 'left',
      content: buildMenu(entries),
      className: 'history-menu',
      minWidth: 200,
    });
  }

  private openSettingsMenu(anchor: HTMLElement): void {
    const ctx = this.activeContext();
    if (!ctx) {
      return;
    }
    const { state, active } = ctx;
    const entries: MenuEntry[] = [
      { label: this.tr('gitview.settings.pullStrategy'), disabled: true },
    ];
    for (const strategy of ['merge', 'rebase', 'ff-only'] as PullStrategy[]) {
      entries.push({
        label: this.strategyName(strategy),
        checked: state.pullStrategy === strategy,
        onClick: () => {
          if (this.state) {
            this.state = { ...this.state, pullStrategy: strategy };
          }
          postToHost({ type: 'setPullStrategy', strategy });
          this.render();
        },
      });
    }
    entries.push(
      'separator',
      {
        label: this.tr('gitview.settings.branches'),
        icon: 'branch',
        onClick: () => postToHost({ type: 'manageBranches', repoRoot: active.root }),
      },
      {
        label: this.tr('gitview.settings.manageRemotes'),
        icon: 'cloud',
        onClick: () => postToHost({ type: 'manageRemotes' }),
      },
      {
        label: this.tr('gitview.settings.refresh'),
        icon: 'sync',
        onClick: () => postToHost({ type: 'refresh' }),
      },
    );
    if (active.conflictCount > 0) {
      entries.push({
        label: this.tr('gitview.settings.resolveConflicts'),
        icon: 'warning',
        onClick: () => postToHost({ type: 'resolveConflicts', repoRoot: active.root }),
      });
    }
    openPopover({
      anchor,
      align: 'right',
      content: buildMenu(entries),
      className: 'settings-menu',
      minWidth: 210,
    });
  }

  private onKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Escape' && isPopoverOpen()) {
      return;
    }
  }
}

const app = new GitViewApp();
app.start();

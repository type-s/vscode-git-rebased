import './styles/base.css';
import './styles/history.css';
import {
  createTranslator,
  type Locale,
  type MessageKey,
  type Translator,
} from '../shared/i18n';
import type {
  HistoryActiveRepo,
  HistoryCommitFileInfo,
  HistoryCommitInfo,
  HistoryState,
  HistoryToHost,
  HistoryToWebview,
} from '../shared/protocol';
import {
  buildMenu,
  clear,
  closePopover,
  h,
  icon,
  onHostMessage,
  openPopover,
  postToHost,
  showToast,
  type MenuEntry,
} from './common';
import { type IconName } from './icons';

const FILE_ICONS: Record<HistoryCommitFileInfo['status'], IconName> = {
  modified: 'file-modified',
  added: 'file-added',
  deleted: 'file-deleted',
  renamed: 'file-renamed',
};

function spinner(className = 'hist-spinner'): HTMLSpanElement {
  const node = h('span', className);
  node.setAttribute('aria-hidden', 'true');
  return node;
}

function formatHistoryDate(iso: string, locale: Locale): string {
  if (!iso) {
    return '';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  try {
    return new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    }).format(date);
  } catch {
    return iso.slice(0, 10);
  }
}

class HistoryApp {
  private root!: HTMLElement;
  private locale: Locale = 'en';
  private t: Translator = createTranslator('en');
  private state: HistoryState | null = null;
  private initialized = false;
  private expanded = new Set<string>();
  private filesByCommit = new Map<string, HistoryCommitFileInfo[]>();
  private loadingCommits = new Set<string>();
  private errorsByCommit = new Map<string, string>();
  private loadingMore = false;
  private lastRepoRoot = '';
  private pendingFocusId: string | null = null;

  start(): void {
    this.root = document.getElementById('root') as HTMLElement;
    onHostMessage<HistoryToWebview>((message) => this.onHostMessage(message));
    postToHost({ type: 'ready' });
  }

  private tr(key: MessageKey, params?: Record<string, string | number>): string {
    return this.t(key, params);
  }

  private onHostMessage(message: HistoryToWebview): void {
    switch (message.type) {
      case 'init':
        this.locale = message.locale;
        this.t = createTranslator(message.locale);
        this.state = message.state;
        this.initialized = true;
        this.syncRepoState();
        this.render();
        break;
      case 'update':
        this.state = message.state;
        this.loadingMore = false;
        this.syncRepoState();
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
      case 'scrollToTop': {
        const list = document.getElementById('hist-list');
        if (list) {
          list.scrollTop = 0;
        }
        break;
      }
      case 'commitFiles': {
        const key = `${message.repoRoot}:${message.hash}`;
        this.loadingCommits.delete(key);
        if (message.error !== undefined) {
          this.errorsByCommit.set(key, message.error);
          this.filesByCommit.delete(key);
        } else {
          this.errorsByCommit.delete(key);
          this.filesByCommit.set(key, message.files ?? []);
        }
        if (this.state?.active?.root === message.repoRoot) {
          this.pendingFocusId = `hist-commit-${message.hash}`;
          this.render();
        }
        break;
      }
    }
  }

  private activeContext(): { state: HistoryState; active: HistoryActiveRepo } | null {
    if (!this.initialized || !this.state || !this.state.active) {
      return null;
    }
    return { state: this.state, active: this.state.active };
  }

  private syncRepoState(): void {
    const active = this.state?.active;
    const root = active?.root ?? '';
    if (root !== this.lastRepoRoot) {
      this.lastRepoRoot = root;
      this.expanded.clear();
      this.filesByCommit.clear();
      this.loadingCommits.clear();
      this.errorsByCommit.clear();
      this.loadingMore = false;
      return;
    }
    if (!active) {
      return;
    }
    const hashes = new Set(active.commits.map((commit) => commit.hash));
    for (const hash of [...this.expanded]) {
      if (!hashes.has(hash)) {
        this.expanded.delete(hash);
      }
    }
  }

  private commitKey(hash: string): string {
    return `${this.state?.active?.root ?? ''}:${hash}`;
  }

  // -------------------------------------------------------------------------
  // Rendering
  // -------------------------------------------------------------------------

  private render(): void {
    closePopover();
    const previousList = document.getElementById('hist-list');
    const scrollTop = previousList?.scrollTop ?? 0;
    const activeEl = document.activeElement;
    const focusId =
      this.pendingFocusId ??
      (activeEl instanceof HTMLElement && activeEl.id ? activeEl.id : null);
    this.pendingFocusId = null;

    clear(this.root);
    const app = h('div', 'app history-app');
    const ctx = this.activeContext();
    if (!ctx) {
      app.append(this.buildNoRepo());
      this.root.append(app);
      return;
    }
    const { state, active } = ctx;
    const header = this.buildHeader(state, active);
    if (header) {
      app.append(header);
    }
    const list = h('div', 'hist-list');
    list.id = 'hist-list';
    if (!active.hasHead || active.commits.length === 0) {
      list.append(this.buildEmpty());
    } else {
      for (const commit of active.commits) {
        list.append(this.buildCommitRow(commit));
        if (this.expanded.has(commit.hash)) {
          list.append(this.buildCommitFiles(commit, active));
        }
      }
      if (active.hasMore) {
        const more = h(
          'button',
          'hist-load-more',
          this.loadingMore ? this.tr('history.loadingMore') : this.tr('history.loadMore'),
        );
        more.type = 'button';
        more.id = 'hist-load-more';
        more.disabled = this.loadingMore;
        more.addEventListener('click', () => this.loadMore());
        list.append(more);
      }
    }
    app.append(list);
    this.root.append(app);
    list.scrollTop = scrollTop;
    if (focusId) {
      const target = document.getElementById(focusId);
      if (target instanceof HTMLElement && !(target as HTMLButtonElement).disabled) {
        target.focus({ preventScroll: true });
      }
    }
  }

  private buildNoRepo(): HTMLElement {
    const wrap = h('div', 'hist-empty-full');
    wrap.append(icon('branch', 'hist-empty-icon'));
    wrap.append(h('div', 'hist-empty-title', this.tr('gitview.changes.noRepo')));
    wrap.append(h('div', 'hist-empty-hint', this.tr('gitview.changes.noRepoHint')));
    return wrap;
  }

  private buildEmpty(): HTMLElement {
    const wrap = h('div', 'hist-empty');
    wrap.append(icon('history', 'hist-empty-icon'));
    wrap.append(h('div', 'hist-empty-title', this.tr('history.empty')));
    wrap.append(h('div', 'hist-empty-hint', this.tr('history.emptyHint')));
    return wrap;
  }

  private buildHeader(state: HistoryState, active: HistoryActiveRepo): HTMLElement | null {
    const showRepoSwitch = state.repos.length > 1;
    // The commit list already shows the checked-out ref, so the header row is
    // only needed for repository switching or detached HEAD.
    if (!showRepoSwitch && !active.detached) {
      return null;
    }
    const header = h('div', 'hist-header');
    const row1 = h('div', 'hist-header-row');
    if (showRepoSwitch) {
      const repoBtn = h('button', 'hist-repo-btn');
      repoBtn.type = 'button';
      repoBtn.id = 'hist-repo-btn';
      repoBtn.title = this.tr('history.repo.switch');
      repoBtn.append(h('span', 'hist-repo-name', active.name), icon('chevron-down', 'hist-chevron-sm'));
      repoBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        this.openRepoMenu(repoBtn, state);
      });
      row1.append(repoBtn);
    } else {
      row1.append(h('span', 'hist-repo-name', active.name));
    }
    if (active.detached) {
      row1.append(h('div', 'spacer'));
      const branchPill = h('span', 'hist-branch-pill');
      branchPill.append(icon('branch'));
      branchPill.append(
        h('span', 'hist-branch-name', this.tr('gitview.branch.detached')),
      );
      row1.append(branchPill);
    }
    header.append(row1);
    return header;
  }

  private openRepoMenu(anchor: HTMLElement, state: HistoryState): void {
    const entries: MenuEntry[] = state.repos.map((repo) => ({
      label: repo.name,
      checked: state.activeRepoRoot === repo.root,
      onClick: () => {
        postToHost({ type: 'selectRepo', root: repo.root });
      },
    }));
    openPopover({
      anchor,
      align: 'left',
      content: buildMenu(entries),
      className: 'repo-menu',
      minWidth: 200,
    });
  }

  private isMerge(commit: HistoryCommitInfo): boolean {
    return commit.parents.length > 1;
  }

  private commitAuthors(commit: HistoryCommitInfo): string[] {
    const seen = new Set<string>();
    const authors: string[] = [];
    for (const value of [commit.author, ...(commit.coAuthors ?? [])]) {
      const name = (value ?? '').trim();
      if (!name) {
        continue;
      }
      const key = name.toLowerCase();
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      authors.push(name);
    }
    return authors;
  }

  private buildCommitRow(commit: HistoryCommitInfo): HTMLElement {
    const merge = this.isMerge(commit);
    const expanded = this.expanded.has(commit.hash);
    const dateText = formatHistoryDate(commit.date, this.locale);
    const row = h(
      'div',
      `hist-row${merge ? ' merge' : ''}${expanded ? ' expanded' : ''}`,
    );
    row.id = `hist-commit-${commit.hash}`;
    row.dataset.hash = commit.hash;
    row.dataset.merge = merge ? 'true' : 'false';
    row.tabIndex = 0;
    row.setAttribute('role', 'button');
    row.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    const tooltip = [
      this.tr(merge ? 'history.hint.merge' : 'history.hint.commit'),
      commit.subject,
      [this.commitAuthors(commit).join(', '), dateText].filter(Boolean).join(' · '),
      commit.refs.map((ref) => ref.replace(' -> ', ' → ')).join(', '),
      commit.hash,
    ].filter((line) => Boolean(line));
    row.title = tooltip.join('\n');
    row.addEventListener('click', () => this.toggleCommit(commit.hash));
    row.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        this.toggleCommit(commit.hash);
      }
    });

    const lead = h('span', 'hist-lead');
    const chevron = h('span', 'hist-chevron');
    chevron.append(icon(expanded ? 'chevron-down' : 'chevron-right'));
    lead.append(chevron);
    if (merge) {
      const node = h('span', 'hist-node merge');
      node.append(icon('merge'));
      lead.append(node);
    } else {
      const node = h('span', 'hist-node');
      node.append(h('span', 'hist-node-dot'));
      lead.append(node);
    }
    row.append(lead);

    const content = h('div', 'hist-content');
    const top = h('div', 'hist-top');
    const subject = h('span', 'hist-subject', commit.subject || '—');
    subject.title = commit.subject;
    subject.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.openCopyMenu(event.clientX, event.clientY, 'message', commit.subject);
    });
    top.append(subject);
    const hash = h('span', 'hist-hash', commit.shortHash);
    hash.title = commit.hash;
    hash.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.openCopyMenu(event.clientX, event.clientY, 'hash', commit.hash);
    });
    top.append(hash);
    content.append(top);
    row.append(content);
    return row;
  }

  private openCopyMenu(
    x: number,
    y: number,
    kind: 'hash' | 'message',
    text: string,
  ): void {
    if (!text) {
      return;
    }
    openPopover({
      point: { x, y },
      content: buildMenu([
        {
          label: this.tr(kind === 'hash' ? 'history.menu.copyHash' : 'history.menu.copyMessage'),
          icon: 'copy',
          onClick: () => {
            postToHost({ type: 'copyText', text, kind } satisfies HistoryToHost);
          },
        },
      ]),
      className: 'context-menu',
    });
  }

  private buildCommitDetails(commit: HistoryCommitInfo): HTMLElement | null {
    const merge = this.isMerge(commit);
    const details = h('div', 'hist-details');
    const meta = h('div', 'hist-meta');
    const authors = this.commitAuthors(commit);
    if (authors.length === 1) {
      const author = h('span', 'hist-author', authors[0]);
      author.title = authors[0];
      meta.append(author);
    } else if (authors.length > 1) {
      const wrap = h('span', 'hist-authors');
      authors.forEach((name, index) => {
        if (index > 0) {
          wrap.append(h('span', 'hist-meta-sep', ', '));
        }
        const author = h('span', 'hist-author', name);
        author.title = name;
        wrap.append(author);
      });
      meta.append(wrap);
    }
    const dateText = formatHistoryDate(commit.date, this.locale);
    if (dateText) {
      if (authors.length > 0) {
        meta.append(h('span', 'hist-meta-sep', '·'));
      }
      meta.append(h('span', 'hist-date', dateText));
    }
    if (merge) {
      meta.append(h('span', 'hist-badge', this.tr('history.badge.merge')));
    }
    if (meta.childNodes.length > 0) {
      details.append(meta);
    }
    if (commit.refs.length > 0) {
      const refs = h('div', 'hist-refs');
      for (const ref of commit.refs) {
        const head = ref === 'HEAD' || ref.startsWith('HEAD -> ');
        const chip = h('span', `hist-ref${head ? ' head' : ''}`, ref.replace(' -> ', ' → '));
        chip.title = ref;
        refs.append(chip);
      }
      details.append(refs);
    }
    return details.childNodes.length > 0 ? details : null;
  }

  private toggleCommit(hash: string): void {
    if (this.expanded.has(hash)) {
      this.expanded.delete(hash);
      this.pendingFocusId = `hist-commit-${hash}`;
      this.render();
      return;
    }
    this.expanded.add(hash);
    const key = this.commitKey(hash);
    if (!this.filesByCommit.has(key) && !this.loadingCommits.has(key)) {
      this.requestCommitFiles(hash);
      return;
    }
    this.pendingFocusId = `hist-commit-${hash}`;
    this.render();
  }

  private requestCommitFiles(hash: string): void {
    const active = this.state?.active;
    if (!active) {
      return;
    }
    const key = this.commitKey(hash);
    this.errorsByCommit.delete(key);
    this.loadingCommits.add(key);
    this.pendingFocusId = `hist-commit-${hash}`;
    postToHost({ type: 'loadCommitFiles', repoRoot: active.root, hash } satisfies HistoryToHost);
    this.render();
  }

  private retryCommitFiles(hash: string): void {
    this.requestCommitFiles(hash);
  }

  private buildCommitFiles(commit: HistoryCommitInfo, active: HistoryActiveRepo): HTMLElement {
    const merge = this.isMerge(commit);
    const key = this.commitKey(commit.hash);
    const wrap = h('div', 'hist-files');
    wrap.dataset.hash = commit.hash;
    const details = this.buildCommitDetails(commit);
    if (details) {
      wrap.append(details);
    }
    wrap.append(
      h(
        'div',
        'hist-files-title',
        this.tr(merge ? 'history.files.title' : 'history.files.changedTitle'),
      ),
    );
    if (this.loadingCommits.has(key)) {
      const loading = h('div', 'hist-files-state');
      loading.append(spinner('hist-spinner'), h('span', '', this.tr('history.files.loading')));
      wrap.append(loading);
      return wrap;
    }
    const error = this.errorsByCommit.get(key);
    if (error) {
      const state = h('div', 'hist-files-state error');
      state.append(icon('warning', 'hist-state-icon'));
      state.append(h('span', 'hist-files-error', this.tr('history.files.error', { message: error })));
      const retry = h('button', 'hist-retry', this.tr('history.action.retry'));
      retry.type = 'button';
      retry.id = `hist-retry-${commit.hash}`;
      retry.addEventListener('click', (event) => {
        event.stopPropagation();
        this.retryCommitFiles(commit.hash);
      });
      state.append(retry);
      wrap.append(state);
      return wrap;
    }
    const files = this.filesByCommit.get(key);
    if (!files) {
      const loading = h('div', 'hist-files-state');
      loading.append(spinner('hist-spinner'), h('span', '', this.tr('history.files.loading')));
      wrap.append(loading);
      return wrap;
    }
    if (files.length === 0) {
      const empty = h('div', 'hist-files-state empty');
      empty.append(
        h(
          'div',
          'hist-files-empty-title',
          this.tr(merge ? 'history.files.empty' : 'history.files.emptyCommit'),
        ),
      );
      empty.append(
        h(
          'div',
          'hist-files-empty-hint',
          this.tr(merge ? 'history.files.emptyHint' : 'history.files.emptyCommitHint'),
        ),
      );
      wrap.append(empty);
      return wrap;
    }
    for (const file of files) {
      const row = h('button', 'hist-file-row');
      row.type = 'button';
      row.dataset.path = file.path;
      row.dataset.status = file.status;
      if (file.oldPath) {
        row.dataset.oldPath = file.oldPath;
      }
      const displayPath = file.oldPath ? `${file.oldPath} → ${file.path}` : file.path;
      row.title = `${displayPath}\n${this.tr(merge ? 'history.files.open' : 'history.files.openDiff')}`;
      row.append(icon(FILE_ICONS[file.status] ?? 'file-modified', 'hist-file-icon'));
      row.append(h('span', 'hist-file-name', file.name));
      if (file.directory) {
        row.append(h('span', 'hist-file-dir', file.directory));
      }
      row.append(icon('compare', 'hist-file-action'));
      row.addEventListener('click', (event) => {
        event.stopPropagation();
        if (merge) {
          postToHost({
            type: 'openMergeReview',
            repoRoot: active.root,
            hash: commit.hash,
            path: file.path,
          } satisfies HistoryToHost);
        } else {
          postToHost({
            type: 'openCommitDiff',
            repoRoot: active.root,
            hash: commit.hash,
            path: file.path,
            ...(file.oldPath ? { oldPath: file.oldPath } : {}),
            status: file.status,
          } satisfies HistoryToHost);
        }
      });
      wrap.append(row);
    }
    return wrap;
  }

  private loadMore(): void {
    if (this.loadingMore) {
      return;
    }
    this.loadingMore = true;
    this.pendingFocusId = 'hist-load-more';
    postToHost({ type: 'loadMore' } satisfies HistoryToHost);
    this.render();
  }
}

const app = new HistoryApp();
app.start();

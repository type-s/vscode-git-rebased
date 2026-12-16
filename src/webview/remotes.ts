import './styles/base.css';
import './styles/remotes.css';
import { createTranslator, type Locale, type MessageKey, type Translator } from '../shared/i18n';
import type {
  RemoteInfo,
  RemoteRepoInfo,
  RemoteStartAction,
  RemotesState,
  RemotesToWebview,
} from '../shared/protocol';
import { isValidRemoteName } from '../shared/remoteRules';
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
  type MenuEntry,
} from './common';

type Selection = { kind: 'repo'; root: string } | { kind: 'remote'; root: string; name: string };

type RowModel =
  | { kind: 'repo'; root: string; name: string; remotes: RemoteInfo[] }
  | { kind: 'remote'; root: string; repoName: string; remote: RemoteInfo };

interface DefineModal {
  kind: 'define';
  mode: 'add' | 'edit';
  repoRoot: string;
  repoName: string;
  originalName: string;
  originalUrl: string;
  name: string;
  url: string;
  fetch: boolean;
  nameError: string | null;
  urlError: string | null;
  urlCheckError: string | null;
  topError: string | null;
  checkFailedUrl: string | null;
  phase: 'idle' | 'checking' | 'saving';
  requestId: number | null;
}

interface ConfirmRemoveModal {
  kind: 'confirmRemove';
  repoRoot: string;
  repoName: string;
  remoteName: string;
  remoteUrl: string;
  phase: 'idle' | 'saving';
  requestId: number | null;
  error: string | null;
}

interface FetchModal {
  kind: 'fetch';
  repoRoot: string;
  repoName: string;
  remoteName: string;
  remoteUrl: string;
  phase: 'fetching' | 'error';
  requestId: number | null;
  error: string | null;
}

type Modal = DefineModal | ConfirmRemoveModal | FetchModal;

interface FocusTarget {
  id: string;
  select?: boolean;
}

function compareRemoteNames(a: string, b: string): number {
  if (a === b) return 0;
  if (a === 'origin') return -1;
  if (b === 'origin') return 1;
  return a < b ? -1 : 1;
}

function spinner(className = 'spinner'): HTMLSpanElement {
  const node = h('span', className);
  node.setAttribute('aria-hidden', 'true');
  return node;
}

class RemotesApp {
  private root!: HTMLElement;
  private locale: Locale = 'en';
  private t: Translator = createTranslator('en');
  private state: RemotesState = { repos: [] };
  private selection: Selection | null = null;
  private modal: Modal | null = null;
  private pendingFocus: FocusTarget | null = null;
  private seq = 0;

  start(): void {
    this.root = document.getElementById('root') as HTMLElement;
    onHostMessage<RemotesToWebview>((message) => this.onHostMessage(message));
    window.addEventListener('keydown', (event) => this.onKeyDown(event));
    postToHost({ type: 'ready' });
  }

  // -------------------------------------------------------------------------
  // Translations and state helpers
  // -------------------------------------------------------------------------

  private tr(key: MessageKey, params?: Record<string, string | number>): string {
    return this.t(key, params);
  }

  private normalizeState(state: RemotesState): RemotesState {
    const repos = state.repos
      .map((repo) => ({
        ...repo,
        remotes: [...repo.remotes]
          .map((remote) => ({ ...remote }))
          .sort((a, b) => compareRemoteNames(a.name, b.name)),
      }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.root.localeCompare(b.root));
    return { repos };
  }

  private applyState(state: RemotesState): void {
    this.state = this.normalizeState(state);
    this.ensureSelection();
  }

  private findRepo(root: string): RemoteRepoInfo | undefined {
    return this.state.repos.find((repo) => repo.root === root);
  }

  private findRemote(root: string, name: string): { repo: RemoteRepoInfo; remote: RemoteInfo } | null {
    const repo = this.findRepo(root);
    const remote = repo?.remotes.find((item) => item.name === name);
    return repo && remote ? { repo, remote } : null;
  }

  private rowKey(row: RowModel): string {
    return row.kind === 'repo' ? `repo:${row.root}` : `remote:${row.root}:${row.remote.name}`;
  }

  private selKey(selection: Selection | null): string {
    if (!selection) return '';
    return selection.kind === 'repo'
      ? `repo:${selection.root}`
      : `remote:${selection.root}:${selection.name}`;
  }

  private selectionForRow(row: RowModel): Selection {
    return row.kind === 'repo'
      ? { kind: 'repo', root: row.root }
      : { kind: 'remote', root: row.root, name: row.remote.name };
  }

  private ensureSelection(): void {
    const sel = this.selection;
    if (!sel) return;
    if (sel.kind === 'repo') {
      if (!this.findRepo(sel.root)) this.selection = null;
    } else if (!this.findRemote(sel.root, sel.name)) {
      this.selection = null;
    }
  }

  private selectedRemote(): { repo: RemoteRepoInfo; remote: RemoteInfo } | null {
    const sel = this.selection;
    if (!sel || sel.kind !== 'remote') return null;
    return this.findRemote(sel.root, sel.name);
  }

  private rowModels(): RowModel[] {
    const repos = this.state.repos;
    if (repos.length === 0) return [];
    const multi = repos.length > 1;
    const rows: RowModel[] = [];
    for (const repo of repos) {
      if (multi) {
        rows.push({ kind: 'repo', root: repo.root, name: repo.name, remotes: repo.remotes });
      }
      for (const remote of repo.remotes) {
        rows.push({ kind: 'remote', root: repo.root, repoName: repo.name, remote });
      }
    }
    return rows;
  }

  private targetRepoForAdd(): RemoteRepoInfo | undefined {
    const sel = this.selection;
    if (sel) {
      const repo = this.findRepo(sel.root);
      if (repo) return repo;
    }
    return this.state.repos[0];
  }

  private nextRequestId(): number {
    this.seq += 1;
    return this.seq;
  }

  // -------------------------------------------------------------------------
  // Host messages
  // -------------------------------------------------------------------------

  private onHostMessage(message: RemotesToWebview): void {
    switch (message.type) {
      case 'init':
        this.locale = message.locale;
        this.t = createTranslator(message.locale);
        this.applyState(message.state);
        this.render();
        break;
      case 'update':
        this.applyState(message.state);
        this.render();
        break;
      case 'locale':
        if (this.locale !== message.locale) {
          this.locale = message.locale;
          this.t = createTranslator(message.locale);
          this.render();
        }
        break;
      case 'startAction':
        this.handleStartAction(message.action);
        break;
      case 'urlCheckResult':
        this.onUrlCheckResult(message.requestId, message.ok, message.error);
        break;
      case 'operationResult':
        this.onOperationResult(message);
        break;
      case 'notice':
        showToast(message.notice.level, message.notice.message);
        break;
    }
  }

  private handleStartAction(action: RemoteStartAction): void {
    if (action.kind === 'add') {
      this.openAddModal(action.repoRoot);
    } else {
      this.openEditModal(action.repoRoot, action.name);
    }
  }

  private onUrlCheckResult(requestId: number, ok: boolean, error?: string): void {
    const modal = this.modal;
    if (!modal || modal.kind !== 'define' || modal.phase !== 'checking' || modal.requestId !== requestId) {
      return;
    }
    if (ok) {
      this.submitDefine(modal);
      return;
    }
    modal.phase = 'idle';
    modal.urlCheckError = error || this.tr('remotes.validation.urlInvalid');
    modal.checkFailedUrl = modal.url.trim();
    this.pendingFocus = { id: 'remote-url-input' };
    this.render();
  }

  private onOperationResult(message: Extract<RemotesToWebview, { type: 'operationResult' }>): void {
    if (message.state) {
      this.applyState(message.state);
    }
    const modal = this.modal;
    if (!modal) {
      this.render();
      return;
    }
    if (modal.kind === 'define') {
      if (modal.phase !== 'saving' || modal.requestId !== message.requestId) {
        this.render();
        return;
      }
      if (message.ok) {
        const name = modal.name.trim();
        const repoRoot = modal.repoRoot;
        const mode = modal.mode;
        const warning = message.warning;
        this.modal = null;
        this.selection = { kind: 'remote', root: repoRoot, name };
        if (warning) {
          showToast('warning', this.tr('remotes.toast.savedFetchFailed', { message: warning }));
        } else {
          showToast(
            'success',
            this.tr(mode === 'add' ? 'remotes.toast.added' : 'remotes.toast.updated', { name }),
          );
        }
        this.render();
      } else {
        modal.phase = 'idle';
        modal.topError = this.tr(modal.mode === 'add' ? 'remotes.error.add' : 'remotes.error.update', {
          message: message.error ?? '',
        });
        this.pendingFocus = { id: 'define-ok' };
        this.render();
      }
      return;
    }
    if (modal.kind === 'confirmRemove') {
      if (modal.phase !== 'saving' || modal.requestId !== message.requestId) {
        this.render();
        return;
      }
      if (message.ok) {
        const name = modal.remoteName;
        this.modal = null;
        this.selection = null;
        showToast('success', this.tr('remotes.toast.removed', { name }));
        this.render();
      } else {
        modal.phase = 'idle';
        modal.error = message.error ?? '';
        this.pendingFocus = { id: 'confirm-ok' };
        this.render();
      }
      return;
    }
    // Fetch modal
    if (modal.requestId !== message.requestId) {
      this.render();
      return;
    }
    if (message.ok) {
      const name = modal.remoteName;
      this.modal = null;
      showToast('success', this.tr('remotes.toast.fetched', { name }));
      this.render();
    } else {
      modal.phase = 'error';
      modal.error = message.error ?? '';
      this.pendingFocus = { id: 'fetch-close' };
      this.render();
    }
  }

  // -------------------------------------------------------------------------
  // Focus helpers
  // -------------------------------------------------------------------------

  private captureFocus(): FocusTarget & { start: number | null; end: number | null } | null {
    const active = document.activeElement;
    if (active instanceof HTMLInputElement && active.id) {
      const isText = active.type === 'text';
      return {
        id: active.id,
        start: isText ? active.selectionStart : null,
        end: isText ? active.selectionEnd : null,
      };
    }
    return null;
  }

  private restoreFocus(
    target: (FocusTarget & { start?: number | null; end?: number | null }) | null,
  ): void {
    if (!target) return;
    const el = document.getElementById(target.id);
    if (!(el instanceof HTMLElement)) return;
    el.focus({ preventScroll: true });
    if (el instanceof HTMLInputElement) {
      if (target.select) {
        el.select();
      } else if (target.start !== null && target.start !== undefined && target.end !== null && target.end !== undefined) {
        try {
          el.setSelectionRange(target.start, target.end);
        } catch {
          // ignore
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // Rendering
  // -------------------------------------------------------------------------

  private render(): void {
    closePopover();
    const pending = this.pendingFocus;
    const previous = pending ? null : this.captureFocus();
    this.pendingFocus = null;

    clear(this.root);
    const app = h('div', 'app remotes-app');

    const titleBar = h('div', 'window-title');
    titleBar.append(h('span', 'window-title-text', this.tr('remotes.title')));
    app.append(titleBar);

    const selRemote = this.selectedRemote();
    const hasRepos = this.state.repos.length > 0;
    const busy = this.isBusy();

    const main = h('div', 'remotes-main');
    const toolbar = h('div', 'remotes-toolbar');
    const addBtn = iconButton('plus', this.tr('remotes.tip.add'), () => this.openAddModal(), 'remotes-tool-btn');
    addBtn.id = 'remotes-add';
    addBtn.disabled = busy || !hasRepos;
    const removeBtn = iconButton('minus', this.tr('remotes.tip.remove'), () => this.removeSelected(), 'remotes-tool-btn');
    removeBtn.id = 'remotes-remove';
    removeBtn.disabled = busy || !selRemote;
    const editBtn = iconButton('edit', this.tr('remotes.tip.edit'), () => this.editSelected(), 'remotes-tool-btn');
    editBtn.id = 'remotes-edit';
    editBtn.disabled = busy || !selRemote;
    toolbar.append(addBtn, removeBtn, editBtn);
    main.append(toolbar);

    const wrap = h('div', 'remotes-table-wrap');
    if (!hasRepos) {
      wrap.append(this.buildEmptyState('remotes.empty.noRepos.title', 'remotes.empty.noRepos.body'));
    } else {
      const multi = this.state.repos.length > 1;
      const rows = this.rowModels();
      const table = h('div', 'remotes-table');
      const thead = h('div', 'remotes-thead');
      thead.append(h('div', 'remotes-th col-name', this.tr('remotes.column.name')));
      thead.append(h('div', 'remotes-th col-url', this.tr('remotes.column.url')));
      table.append(thead);
      const tbody = h('div', 'remotes-tbody');
      const selectedKey = this.selKey(this.selection);
      for (const row of rows) {
        tbody.append(this.buildRow(row, multi, selectedKey));
      }
      if (rows.length === 0) {
        tbody.append(
          this.buildEmptyState('remotes.empty.title', 'remotes.empty.body', 'remotes-empty-inline'),
        );
      }
      table.append(tbody);
      wrap.append(table);
    }
    main.append(wrap);
    app.append(main);

    const footer = h('div', 'remotes-footer');
    footer.append(h('span', 'remotes-hint', this.tr('remotes.hint.applied')));
    footer.append(h('div', 'spacer'));
    const okBtn = button('btn-primary', this.tr('remotes.ok'), {
      id: 'remotes-ok',
      onClick: () => postToHost({ type: 'close' }),
    });
    footer.append(okBtn);
    app.append(footer);

    if (this.modal) {
      app.append(this.buildModal(this.modal));
    }
    this.root.append(app);
    this.restoreFocus(pending ?? previous);
  }

  private isBusy(): boolean {
    const modal = this.modal;
    if (!modal) return false;
    if (modal.kind === 'define') return modal.phase !== 'idle';
    if (modal.kind === 'confirmRemove') return modal.phase === 'saving';
    return modal.phase === 'fetching';
  }

  private buildEmptyState(
    titleKey: MessageKey,
    bodyKey: MessageKey,
    className = '',
  ): HTMLElement {
    const box = h('div', `remotes-empty ${className}`.trim());
    box.append(icon('cloud', 'remotes-empty-icon'));
    box.append(h('div', 'remotes-empty-title', this.tr(titleKey)));
    box.append(h('div', 'remotes-empty-body', this.tr(bodyKey)));
    return box;
  }

  private buildRow(row: RowModel, multi: boolean, selectedKey: string): HTMLElement {
    const key = this.rowKey(row);
    const selected = key === selectedKey;
    const isRepo = row.kind === 'repo';
    const rowEl = h(
      'div',
      `remotes-row ${isRepo ? 'repo-row' : 'remote-row'}${selected ? ' selected' : ''}${multi && !isRepo ? ' indented' : ''}`,
    );
    rowEl.dataset.key = key;
    rowEl.dataset.kind = row.kind;
    rowEl.dataset.root = row.root;
    if (!isRepo) rowEl.dataset.name = row.remote.name;
    rowEl.setAttribute('role', 'row');
    rowEl.setAttribute('aria-selected', selected ? 'true' : 'false');

    const nameCell = h('div', 'cell name-cell');
    const urlCell = h('div', 'cell url-cell');
    if (isRepo) {
      nameCell.append(h('span', 'repo-name', row.name));
      urlCell.append(h('span', 'repo-url-placeholder', ''));
      nameCell.title = row.name;
    } else {
      nameCell.append(h('span', 'remote-name', row.remote.name));
      urlCell.append(h('span', 'remote-url', row.remote.url));
      nameCell.title = row.remote.name;
      urlCell.title = row.remote.url;
    }
    rowEl.append(nameCell, urlCell);

    rowEl.addEventListener('click', () => {
      if (this.isBusy()) return;
      this.setSelection(this.selectionForRow(row));
    });
    rowEl.addEventListener('dblclick', () => {
      if (this.isBusy()) return;
      if (row.kind === 'remote') {
        this.openEditModal(row.root, row.remote.name);
      }
    });
    rowEl.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      if (this.isBusy()) return;
      const selection = this.selectionForRow(row);
      this.selection = selection;
      this.render();
      this.openRowMenu(event.clientX, event.clientY, row);
    });
    return rowEl;
  }

  private buildModal(modal: Modal): HTMLElement {
    if (modal.kind === 'define') return this.buildDefineModal(modal);
    if (modal.kind === 'confirmRemove') return this.buildConfirmModal(modal);
    return this.buildFetchModal(modal);
  }

  private buildDefineModal(modal: DefineModal): HTMLElement {
    const locked = modal.phase !== 'idle';
    const overlay = h('div', 'modal-backdrop');
    const card = h('div', 'modal-card define-card');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    card.setAttribute('aria-labelledby', 'define-title');

    const title = h('h2', 'modal-title', this.tr('remotes.define.title'));
    title.id = 'define-title';
    card.append(title);
    card.append(
      h('div', 'modal-repo-line', this.tr('remotes.define.repository', { name: modal.repoName })),
    );

    const form = h('form', 'define-form');
    form.noValidate = true;
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      this.onDefineOk(modal);
    });

    const grid = h('div', 'form-grid');

    // Name field
    const nameLabel = h('label', 'form-label', this.tr('remotes.define.name'));
    nameLabel.htmlFor = 'remote-name-input';
    const nameWrap = h('div', 'field-wrap');
    const nameInput = h('input', `field-input${modal.nameError ? ' invalid' : ''}`);
    nameInput.type = 'text';
    nameInput.id = 'remote-name-input';
    nameInput.value = modal.name;
    nameInput.placeholder = this.tr('remotes.define.namePlaceholder');
    nameInput.autocomplete = 'off';
    nameInput.spellcheck = false;
    nameInput.disabled = locked;
    nameInput.addEventListener('input', () => {
      modal.name = nameInput.value;
      modal.nameError = null;
      nameInput.classList.remove('invalid');
      nameWrap.querySelectorAll('.field-error').forEach((node) => node.remove());
      this.clearTopError(card, modal);
    });
    nameWrap.append(nameInput);
    if (modal.nameError) {
      const error = h('div', 'field-error', modal.nameError);
      error.setAttribute('role', 'alert');
      nameWrap.append(error);
    }
    grid.append(nameLabel, nameWrap);

    // URL field
    const urlLabel = h('label', 'form-label', this.tr('remotes.define.url'));
    urlLabel.htmlFor = 'remote-url-input';
    const urlWrap = h('div', 'field-wrap');
    const urlInputBox = h('div', 'input-spinner-wrap');
    const urlInput = h(
      'input',
      `field-input${modal.urlError || modal.urlCheckError ? ' invalid' : ''}`,
    );
    urlInput.type = 'text';
    urlInput.id = 'remote-url-input';
    urlInput.value = modal.url;
    urlInput.placeholder = this.tr('remotes.define.urlPlaceholder');
    urlInput.autocomplete = 'off';
    urlInput.spellcheck = false;
    urlInput.disabled = locked;
    urlInput.addEventListener('input', () => {
      modal.url = urlInput.value;
      modal.urlError = null;
      modal.urlCheckError = null;
      modal.checkFailedUrl = null;
      urlInput.classList.remove('invalid');
      urlWrap.querySelectorAll('.field-error, .field-hint').forEach((node) => node.remove());
      this.clearTopError(card, modal);
    });
    urlInputBox.append(urlInput);
    if (modal.phase === 'checking') {
      urlInputBox.append(spinner('spinner input-spinner'));
    }
    urlWrap.append(urlInputBox);
    if (modal.urlError) {
      const error = h('div', 'field-error', modal.urlError);
      error.setAttribute('role', 'alert');
      urlWrap.append(error);
    }
    if (modal.urlCheckError) {
      const error = h('div', 'field-error url-check-error', modal.urlCheckError);
      error.setAttribute('role', 'alert');
      urlWrap.append(error);
      if (modal.checkFailedUrl === modal.url.trim()) {
        urlWrap.append(h('div', 'field-hint', this.tr('remotes.define.okAnyway')));
      }
    }
    grid.append(urlLabel, urlWrap);

    // Fetch checkbox
    grid.append(h('div', 'form-label'));
    const checkWrap = h('div', 'field-wrap checkbox-row');
    const checkLabel = h('label', 'checkbox-label');
    checkLabel.title = this.tr('remotes.define.fetchHint');
    const checkInput = h('input', 'checkbox-input');
    checkInput.type = 'checkbox';
    checkInput.id = 'remote-fetch-input';
    checkInput.checked = modal.fetch;
    checkInput.disabled = locked;
    checkInput.addEventListener('change', () => {
      modal.fetch = checkInput.checked;
    });
    checkLabel.append(checkInput, h('span', 'checkbox-text', this.tr('remotes.define.fetch')));
    checkWrap.append(checkLabel);
    grid.append(checkWrap);
    form.append(grid);

    if (modal.topError) {
      const banner = h('div', 'modal-error-banner', modal.topError);
      banner.setAttribute('role', 'alert');
      form.append(banner);
    }

    const modalFooter = h('div', 'modal-footer');
    const busyWrap = h('div', 'modal-busy');
    if (modal.phase === 'checking') {
      busyWrap.append(spinner(), h('span', '', this.tr('remotes.define.checking')));
    } else if (modal.phase === 'saving') {
      busyWrap.append(spinner(), h('span', '', this.tr('remotes.define.saving')));
    }
    modalFooter.append(busyWrap, h('div', 'spacer'));
    const cancelBtn = button('btn-secondary', this.tr('remotes.define.cancel'), {
      id: 'define-cancel',
      onClick: () => this.cancelModal(),
    });
    cancelBtn.type = 'button';
    cancelBtn.disabled = modal.phase === 'saving';
    const okBtn = button('btn-primary', this.tr('remotes.define.ok'), {
      id: 'define-ok',
    });
    okBtn.type = 'submit';
    okBtn.disabled = modal.phase !== 'idle';
    okBtn.addEventListener('click', (event) => {
      event.stopPropagation();
    });
    modalFooter.append(cancelBtn, okBtn);
    form.append(modalFooter);
    card.append(form);
    overlay.append(card);
    return overlay;
  }

  private clearTopError(card: HTMLElement, modal: DefineModal | ConfirmRemoveModal): void {
    if (modal.kind === 'define') {
      if (!modal.topError) return;
      modal.topError = null;
    } else {
      if (!modal.error) return;
      modal.error = null;
    }
    card.querySelector('.modal-error-banner')?.remove();
  }

  private buildConfirmModal(modal: ConfirmRemoveModal): HTMLElement {
    const overlay = h('div', 'modal-backdrop');
    const card = h('div', 'modal-card confirm-card');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    card.setAttribute('aria-labelledby', 'confirm-title');
    const title = h('h2', 'modal-title', this.tr('remotes.confirm.remove.title'));
    title.id = 'confirm-title';
    card.append(title);
    card.append(
      h(
        'div',
        'confirm-message',
        this.tr('remotes.confirm.remove.message', { name: modal.remoteName, url: modal.remoteUrl }),
      ),
    );
    if (modal.error !== null) {
      const error = h(
        'div',
        'modal-error-banner',
        this.tr('remotes.error.remove', { message: modal.error }),
      );
      error.setAttribute('role', 'alert');
      card.append(error);
    }
    const footer = h('div', 'modal-footer');
    const busyWrap = h('div', 'modal-busy');
    if (modal.phase === 'saving') {
      busyWrap.append(
        spinner(),
        h('span', '', this.tr('remotes.busy.removing', { name: modal.remoteName })),
      );
    }
    footer.append(busyWrap, h('div', 'spacer'));
    const cancelBtn = button('btn-secondary', this.tr('remotes.confirm.cancel'), {
      id: 'confirm-cancel',
      onClick: () => this.cancelModal(),
    });
    cancelBtn.disabled = modal.phase === 'saving';
    const removeBtn = button('btn-danger', this.tr('remotes.confirm.remove.ok'), {
      id: 'confirm-ok',
      onClick: () => this.confirmRemove(modal),
    });
    removeBtn.disabled = modal.phase === 'saving';
    footer.append(cancelBtn, removeBtn);
    card.append(footer);
    overlay.append(card);
    return overlay;
  }

  private buildFetchModal(modal: FetchModal): HTMLElement {
    const overlay = h('div', 'modal-backdrop');
    const card = h('div', 'modal-card fetch-card');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    card.setAttribute('aria-labelledby', 'fetch-title');
    const title = h('h2', 'modal-title', this.tr('remotes.fetch.title'));
    title.id = 'fetch-title';
    card.append(title);
    if (modal.phase === 'fetching') {
      const body = h('div', 'fetch-body');
      body.append(spinner('spinner fetch-spinner'));
      const text = h('div', 'fetch-text');
      text.append(h('div', 'fetch-line', this.tr('remotes.fetch.fetching', { name: modal.remoteName })));
      text.append(h('div', 'fetch-url', modal.remoteUrl));
      body.append(text);
      card.append(body);
    } else {
      const error = h(
        'div',
        'modal-error-banner',
        this.tr('remotes.error.fetch', { message: modal.error ?? '' }),
      );
      error.setAttribute('role', 'alert');
      card.append(error);
      const footer = h('div', 'modal-footer');
      footer.append(h('div', 'spacer'));
      footer.append(
        button('btn-primary', this.tr('remotes.confirm.close'), {
          id: 'fetch-close',
          onClick: () => this.cancelModal(),
        }),
      );
      card.append(footer);
    }
    overlay.append(card);
    return overlay;
  }

  // -------------------------------------------------------------------------
  // Row actions
  // -------------------------------------------------------------------------

  private setSelection(selection: Selection): void {
    this.selection = selection;
    this.render();
    document.querySelector('.remotes-row.selected')?.scrollIntoView({ block: 'nearest' });
  }

  private openRowMenu(x: number, y: number, row: RowModel): void {
    let entries: MenuEntry[];
    if (row.kind === 'repo') {
      entries = [
        {
          label: this.tr('remotes.menu.add'),
          icon: 'plus',
          onClick: () => this.openAddModal(row.root),
        },
      ];
    } else {
      const { root, remote } = row;
      entries = [
        {
          label: this.tr('remotes.menu.edit'),
          icon: 'edit',
          onClick: () => this.openEditModal(root, remote.name),
        },
        {
          label: this.tr('remotes.menu.fetch'),
          icon: 'sync',
          onClick: () => this.openFetchModal(root, remote.name),
        },
        'separator',
        {
          label: this.tr('remotes.menu.remove'),
          icon: 'trash',
          danger: true,
          onClick: () => this.openConfirmRemove(root, remote.name),
        },
      ];
    }
    openPopover({ point: { x, y }, content: buildMenu(entries), className: 'context-menu' });
  }

  private editSelected(): void {
    const selected = this.selectedRemote();
    if (!selected) return;
    this.openEditModal(selected.repo.root, selected.remote.name);
  }

  private removeSelected(): void {
    const selected = this.selectedRemote();
    if (!selected) return;
    this.openConfirmRemove(selected.repo.root, selected.remote.name);
  }

  // -------------------------------------------------------------------------
  // Add / Edit modal
  // -------------------------------------------------------------------------

  private openAddModal(repoRoot?: string): void {
    if (this.modal || this.isBusy()) return;
    const repo = (repoRoot ? this.findRepo(repoRoot) : undefined) ?? this.targetRepoForAdd();
    if (!repo) return;
    const proposedName = repo.remotes.some((remote) => remote.name === 'origin') ? '' : 'origin';
    const modal: DefineModal = {
      kind: 'define',
      mode: 'add',
      repoRoot: repo.root,
      repoName: repo.name,
      originalName: '',
      originalUrl: '',
      name: proposedName,
      url: '',
      fetch: true,
      nameError: null,
      urlError: null,
      urlCheckError: null,
      topError: null,
      checkFailedUrl: null,
      phase: 'idle',
      requestId: null,
    };
    this.modal = modal;
    this.pendingFocus = { id: proposedName ? 'remote-url-input' : 'remote-name-input' };
    this.render();
  }

  private openEditModal(repoRoot: string, name: string): void {
    if (this.modal || this.isBusy()) return;
    const found = this.findRemote(repoRoot, name);
    if (!found) return;
    const modal: DefineModal = {
      kind: 'define',
      mode: 'edit',
      repoRoot: found.repo.root,
      repoName: found.repo.name,
      originalName: found.remote.name,
      originalUrl: found.remote.url,
      name: found.remote.name,
      url: found.remote.url,
      fetch: true,
      nameError: null,
      urlError: null,
      urlCheckError: null,
      topError: null,
      checkFailedUrl: null,
      phase: 'idle',
      requestId: null,
    };
    this.modal = modal;
    this.pendingFocus = { id: 'remote-url-input' };
    this.render();
  }

  private onDefineOk(modal: DefineModal): void {
    if (this.modal !== modal || modal.phase !== 'idle') return;
    const name = modal.name.trim();
    const url = modal.url.trim();
    let nameError: string | null = null;
    let urlError: string | null = null;
    if (!name) {
      nameError = this.tr('remotes.validation.nameEmpty');
    } else if (!isValidRemoteName(name)) {
      nameError = this.tr('remotes.validation.nameInvalid');
    } else {
      const repo = this.findRepo(modal.repoRoot);
      const exclude = modal.mode === 'edit' ? modal.originalName : null;
      if (repo && repo.remotes.some((remote) => remote.name === name && remote.name !== exclude)) {
        nameError = this.tr('remotes.validation.nameDuplicate', { name });
      }
    }
    if (!url) {
      urlError = this.tr('remotes.validation.urlEmpty');
    } else if (url.startsWith('-')) {
      urlError = this.tr('remotes.validation.urlInvalid');
    }
    modal.nameError = nameError;
    modal.urlError = urlError;
    modal.topError = null;
    if (nameError || urlError) {
      this.pendingFocus = { id: nameError ? 'remote-name-input' : 'remote-url-input' };
      this.render();
      return;
    }
    if (modal.mode === 'edit' && name === modal.originalName && url === modal.originalUrl) {
      this.closeModal();
      return;
    }
    if (modal.checkFailedUrl === url) {
      this.submitDefine(modal);
      return;
    }
    modal.phase = 'checking';
    modal.requestId = this.nextRequestId();
    modal.urlCheckError = null;
    modal.topError = null;
    this.render();
    postToHost({ type: 'checkUrl', requestId: modal.requestId, repoRoot: modal.repoRoot, url });
  }

  private submitDefine(modal: DefineModal): void {
    modal.name = modal.name.trim();
    modal.url = modal.url.trim();
    modal.phase = 'saving';
    modal.requestId = this.nextRequestId();
    modal.topError = null;
    modal.urlCheckError = null;
    this.render();
    const requestId = modal.requestId;
    if (modal.mode === 'add') {
      postToHost({
        type: 'addRemote',
        requestId,
        repoRoot: modal.repoRoot,
        name: modal.name,
        url: modal.url,
        fetch: modal.fetch,
      });
    } else {
      postToHost({
        type: 'updateRemote',
        requestId,
        repoRoot: modal.repoRoot,
        oldName: modal.originalName,
        oldUrl: modal.originalUrl,
        name: modal.name,
        url: modal.url,
        fetch: modal.fetch,
      });
    }
  }

  // -------------------------------------------------------------------------
  // Remove / Fetch modals
  // -------------------------------------------------------------------------

  private openConfirmRemove(repoRoot: string, name: string): void {
    if (this.modal || this.isBusy()) return;
    const found = this.findRemote(repoRoot, name);
    if (!found) return;
    this.modal = {
      kind: 'confirmRemove',
      repoRoot: found.repo.root,
      repoName: found.repo.name,
      remoteName: found.remote.name,
      remoteUrl: found.remote.url,
      phase: 'idle',
      requestId: null,
      error: null,
    };
    this.pendingFocus = { id: 'confirm-cancel' };
    this.render();
  }

  private confirmRemove(modal: ConfirmRemoveModal): void {
    if (this.modal !== modal || modal.phase !== 'idle') return;
    modal.phase = 'saving';
    modal.requestId = this.nextRequestId();
    modal.error = null;
    this.render();
    postToHost({
      type: 'removeRemote',
      requestId: modal.requestId,
      repoRoot: modal.repoRoot,
      name: modal.remoteName,
    });
  }

  private openFetchModal(repoRoot: string, name: string): void {
    if (this.modal || this.isBusy()) return;
    const found = this.findRemote(repoRoot, name);
    if (!found) return;
    const modal: FetchModal = {
      kind: 'fetch',
      repoRoot: found.repo.root,
      repoName: found.repo.name,
      remoteName: found.remote.name,
      remoteUrl: found.remote.url,
      phase: 'fetching',
      requestId: this.nextRequestId(),
      error: null,
    };
    this.modal = modal;
    this.render();
    postToHost({
      type: 'fetchRemote',
      requestId: modal.requestId,
      repoRoot: modal.repoRoot,
      name: modal.remoteName,
    });
  }

  // -------------------------------------------------------------------------
  // Closing modals & keyboard
  // -------------------------------------------------------------------------

  private cancelModal(): void {
    const modal = this.modal;
    if (!modal) return;
    if (modal.kind === 'define' && modal.phase === 'saving') return;
    if (modal.kind === 'confirmRemove' && modal.phase === 'saving') return;
    if (modal.kind === 'fetch' && modal.phase === 'fetching') return;
    this.closeModal();
  }

  private closeModal(): void {
    this.modal = null;
    this.pendingFocus = { id: 'remotes-ok' };
    this.render();
  }

  private onKeyDown(event: KeyboardEvent): void {
    const modal = this.modal;
    if (modal) {
      if (event.key === 'Escape') {
        const cancelable =
          (modal.kind === 'define' && modal.phase !== 'saving') ||
          (modal.kind === 'confirmRemove' && modal.phase !== 'saving') ||
          (modal.kind === 'fetch' && modal.phase === 'error');
        if (cancelable) {
          event.preventDefault();
          event.stopPropagation();
          this.cancelModal();
        }
      }
      return;
    }
    if (isPopoverOpen()) {
      return;
    }
    const rows = this.rowModels();
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (rows.length === 0) return;
      event.preventDefault();
      const currentKey = this.selKey(this.selection);
      let index = rows.findIndex((row) => this.rowKey(row) === currentKey);
      if (event.key === 'ArrowDown') {
        index = index < 0 ? 0 : Math.min(rows.length - 1, index + 1);
      } else {
        index = index < 0 ? rows.length - 1 : Math.max(0, index - 1);
      }
      this.setSelection(this.selectionForRow(rows[index]));
      return;
    }
    if (event.key === 'Insert') {
      event.preventDefault();
      this.openAddModal();
      return;
    }
    if (event.key === 'Delete') {
      if (this.selectedRemote()) {
        event.preventDefault();
        this.removeSelected();
      }
      return;
    }
    if (event.key === 'Enter' || event.key === 'F2') {
      if (this.selectedRemote()) {
        event.preventDefault();
        this.editSelected();
      }
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      postToHost({ type: 'close' });
    }
  }
}

const app = new RemotesApp();
app.start();

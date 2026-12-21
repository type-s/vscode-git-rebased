import './styles/base.css';
import './styles/branches.css';
import {
  createTranslator,
  type Locale,
  type MessageKey,
  type Translator,
} from '../shared/i18n';
import type {
  BranchCheckoutStrategy,
  BranchCheckoutTarget,
  BranchRepoState,
  BranchesState,
  BranchesToHost,
  BranchesToWebview,
  LocalBranchInfo,
  OperationKind,
  RemoteBranchInfo,
} from '../shared/protocol';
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

interface ConflictModal {
  kind: 'conflict';
  repoRoot: string;
  target: BranchCheckoutTarget;
  conflicts: string[];
  error: string | null;
}

interface BlockedModal {
  kind: 'blocked';
  repoRoot: string;
  target: BranchCheckoutTarget;
  operation: OperationKind;
}

type Modal = ConflictModal | BlockedModal;

interface PendingCheckout {
  requestId: number;
  repoRoot: string;
  target: BranchCheckoutTarget;
  strategy: BranchCheckoutStrategy;
}

interface FocusTarget {
  id: string;
  start?: number | null;
  end?: number | null;
  select?: boolean;
}

function spinner(className = 'branches-spinner'): HTMLSpanElement {
  const node = h('span', className);
  node.setAttribute('aria-hidden', 'true');
  return node;
}

function targetKey(target: BranchCheckoutTarget): string {
  return target.kind === 'local'
    ? `local:${target.name}`
    : `remote:${target.remote}/${target.branch}`;
}

function targetLabel(target: BranchCheckoutTarget): string {
  return target.kind === 'local' ? target.name : `${target.remote}/${target.branch}`;
}

class BranchesApp {
  private root!: HTMLElement;
  private locale: Locale = 'en';
  private t: Translator = createTranslator('en');
  private state: BranchesState = { repos: [] };
  private filter = '';
  private filterOpen = false;
  private localCollapsed = false;
  private remoteCollapsed = false;
  private modal: Modal | null = null;
  private pendingCheckout: PendingCheckout | null = null;
  private pendingFocus: FocusTarget | null = null;
  private seq = 0;

  start(): void {
    this.root = document.getElementById('root') as HTMLElement;
    onHostMessage<BranchesToWebview>((message) => this.onHostMessage(message));
    window.addEventListener('keydown', (event) => this.onKeyDown(event));
    postToHost({ type: 'ready' });
  }

  private tr(key: MessageKey, params?: Record<string, string | number>): string {
    return this.t(key, params);
  }

  private operationLabel(kind: OperationKind): string {
    const effective = kind === 'none' ? 'generic' : kind;
    const key = `host.operation.${effective}` as MessageKey;
    const text = this.tr(key);
    return text === key ? this.tr('host.operation.generic') : text;
  }

  private applyState(state: BranchesState): void {
    this.state = {
      ...state,
      repos: [...state.repos].sort(
        (a, b) => a.name.localeCompare(b.name) || a.root.localeCompare(b.root),
      ),
    };
  }

  private activeRepo(): BranchRepoState | null {
    return this.state.active ?? null;
  }

  private onHostMessage(message: BranchesToWebview): void {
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
      case 'notice':
        showToast(message.notice.level, message.notice.message);
        break;
      case 'focusFilter':
        this.filterOpen = true;
        this.pendingFocus = { id: 'branches-filter', select: true };
        this.render();
        break;
      case 'checkoutResult':
        this.handleCheckoutResult(message);
        break;
    }
  }

  private handleCheckoutResult(
    message: Extract<BranchesToWebview, { type: 'checkoutResult' }>,
  ): void {
    this.applyState(message.state);
    const pending = this.pendingCheckout;
    if (pending && pending.requestId !== message.requestId) {
      this.render();
      return;
    }
    const fromModal = pending?.strategy === 'smart' || pending?.strategy === 'force';
    this.pendingCheckout = null;
    if (message.status === 'ok') {
      this.modal = null;
      this.pendingFocus = { id: 'branches-filter' };
      if (message.successMessage) {
        showToast('success', message.successMessage);
      }
      if (message.warning) {
        showToast('warning', message.warning);
      }
      this.render();
      return;
    }
    if (message.status === 'conflict') {
      this.modal = {
        kind: 'conflict',
        repoRoot: message.repoRoot,
        target: message.target,
        conflicts: message.conflicts ?? [],
        error: null,
      };
      this.pendingFocus = { id: 'branches-conflict-smart' };
      this.render();
      return;
    }
    if (message.status === 'blocked') {
      this.modal = {
        kind: 'blocked',
        repoRoot: message.repoRoot,
        target: message.target,
        operation: message.operation ?? 'generic',
      };
      this.pendingFocus = { id: 'branches-open-conflicts' };
      this.render();
      return;
    }
    // Error result
    if (fromModal && this.modal?.kind === 'conflict') {
      this.modal.error = message.error ?? '';
      this.pendingFocus = { id: 'branches-conflict-smart' };
      this.render();
      return;
    }
    this.modal = null;
    if (message.error) {
      showToast('error', message.error);
    }
    this.pendingFocus = { id: 'branches-filter' };
    this.render();
  }

  private startCheckout(
    repoRoot: string,
    target: BranchCheckoutTarget,
    strategy: BranchCheckoutStrategy,
  ): void {
    if (this.pendingCheckout) {
      return;
    }
    this.seq += 1;
    this.pendingCheckout = {
      requestId: this.seq,
      repoRoot,
      target,
      strategy,
    };
    if (this.modal?.kind === 'conflict') {
      this.modal.error = null;
    }
    postToHost({
      type: 'checkout',
      requestId: this.seq,
      repoRoot,
      target,
      strategy,
    } satisfies BranchesToHost);
    this.render();
  }

  private isTargetPending(target: BranchCheckoutTarget): boolean {
    return Boolean(
      this.pendingCheckout &&
        targetKey(this.pendingCheckout.target) === targetKey(target),
    );
  }

  private matches(filter: string, ...values: Array<string | undefined>): boolean {
    if (!filter) {
      return true;
    }
    return values.some((value) => (value ?? '').toLowerCase().includes(filter));
  }

  // -------------------------------------------------------------------------
  // Focus helpers
  // -------------------------------------------------------------------------

  private captureFocus(): FocusTarget | null {
    const active = document.activeElement;
    if (active instanceof HTMLInputElement && active.id) {
      return {
        id: active.id,
        start: active.selectionStart,
        end: active.selectionEnd,
      };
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
    if ((element as HTMLButtonElement).disabled) {
      return;
    }
    element.focus({ preventScroll: true });
    if (element instanceof HTMLInputElement && target.select) {
      element.select();
      return;
    }
    if (
      element instanceof HTMLInputElement &&
      target.start !== null &&
      target.start !== undefined &&
      target.end !== null &&
      target.end !== undefined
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
    const previous = this.pendingFocus ? null : this.captureFocus();
    const focus = this.pendingFocus ?? previous;
    this.pendingFocus = null;

    clear(this.root);
    const app = h('div', 'app branches-app');
    const main = h('div', 'branches-main');
    const active = this.activeRepo();
    if (this.state.repos.length === 0 || !active) {
      main.append(this.buildNoRepo());
    } else {
      const topBar = this.buildTopBar(active);
      if (topBar) {
        main.append(topBar);
      }
      if (this.filterOpen) {
        main.append(this.buildFilterBar());
      }
      main.append(this.buildColumns(active));
    }
    app.append(main);
    app.append(this.buildFooter());
    if (this.modal) {
      app.append(
        this.modal.kind === 'conflict'
          ? this.buildConflictModal(this.modal)
          : this.buildBlockedModal(this.modal),
      );
    }
    this.root.append(app);
    this.restoreFocus(focus);
  }

  private buildNoRepo(): HTMLElement {
    const wrap = h('div', 'branches-empty-full');
    wrap.append(icon('branch', 'branches-empty-icon'));
    wrap.append(h('div', 'branches-empty-title', this.tr('gitview.changes.noRepo')));
    wrap.append(h('div', 'branches-empty-hint', this.tr('gitview.changes.noRepoHint')));
    return wrap;
  }

  private buildTopBar(active: BranchRepoState): HTMLElement | null {
    const showRepoSwitch = this.state.repos.length > 1;
    // Normally the branch list already highlights the current branch, so the
    // header row is only needed for repository switching or detached HEAD.
    if (!showRepoSwitch && !active.detached) {
      return null;
    }
    const bar = h('div', 'branches-top');
    if (showRepoSwitch) {
      const repoBtn = h('button', 'branches-repo-btn');
      repoBtn.type = 'button';
      repoBtn.id = 'branches-repo-btn';
      repoBtn.title = this.tr('branches.repo.switch');
      repoBtn.append(h('span', 'branches-repo-name', active.name), icon('chevron-down', 'branches-chevron-sm'));
      repoBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        this.openRepoMenu(repoBtn);
      });
      bar.append(repoBtn);
    } else {
      bar.append(h('span', 'branches-repo-name', active.name));
    }
    if (active.detached) {
      bar.append(h('div', 'spacer'));
      const label = `${this.tr('gitview.branch.detached')}${active.currentCommitShort ? ` · ${active.currentCommitShort}` : ''}`;
      const branchPill = h('span', 'branches-current-pill');
      branchPill.title = label;
      branchPill.append(icon('branch'));
      branchPill.append(h('span', 'branches-current-name', label));
      bar.append(branchPill);
    }
    return bar;
  }

  private openRepoMenu(anchor: HTMLElement): void {
    const entries: MenuEntry[] = this.state.repos.map((repo) => ({
      label: repo.name,
      checked: this.state.activeRepoRoot === repo.root,
      onClick: () => postToHost({ type: 'selectRepo', root: repo.root } satisfies BranchesToHost),
    }));
    openPopover({
      anchor,
      align: 'left',
      content: buildMenu(entries),
      className: 'repo-menu',
      minWidth: 200,
    });
  }

  private buildFilterBar(): HTMLElement {
    const bar = h('div', 'branches-filter-bar');
    const input = h('input', 'branches-filter');
    input.id = 'branches-filter';
    input.type = 'search';
    input.value = this.filter;
    input.placeholder = this.tr('branches.filter.placeholder');
    input.setAttribute('aria-label', this.tr('branches.filter.aria'));
    input.addEventListener('input', () => {
      this.filter = input.value;
      this.render();
    });
    bar.append(input);
    const close = iconButton(
      'x',
      this.tr('branches.filter.close'),
      () => {
        this.filter = '';
        this.filterOpen = false;
        this.render();
      },
      'branches-filter-close',
    );
    close.id = 'branches-filter-close';
    bar.append(close);
    return bar;
  }

  private buildColumns(active: BranchRepoState): HTMLElement {
    const columns = h('div', 'branches-columns');
    columns.append(this.buildPanel('local', active), this.buildPanel('remote', active));
    return columns;
  }

  private buildPanel(kind: 'local' | 'remote', active: BranchRepoState): HTMLElement {
    const filter = this.filter.trim().toLowerCase();
    const localAll = active.local;
    const remoteAll = active.remote;
    const localFiltered = localAll.filter((branch) =>
      this.matches(filter, branch.name, branch.upstream, branch.subject),
    );
    const remoteFiltered = remoteAll.filter((branch) =>
      this.matches(filter, branch.displayName, branch.remote, branch.branch, branch.subject),
    );
    const allCount = kind === 'local' ? localAll.length : remoteAll.length;
    const filtered = kind === 'local' ? localFiltered : remoteFiltered;

    const collapsed = kind === 'local' ? this.localCollapsed : this.remoteCollapsed;
    const panel = h('section', `branches-panel ${kind}${collapsed ? ' collapsed' : ''}`);
    panel.dataset.kind = kind;
    const head = h('button', 'branches-panel-head');
    head.type = 'button';
    head.id = kind === 'local' ? 'branches-local-toggle' : 'branches-remote-toggle';
    head.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    head.append(icon(collapsed ? 'chevron-right' : 'chevron-down', 'branches-panel-chevron'));
    head.append(h('span', 'branches-panel-title', this.tr(kind === 'local' ? 'branches.local' : 'branches.remote')));
    head.append(
      h(
        'span',
        'branches-panel-count',
        allCount === 0
          ? '0'
          : filter && filtered.length !== allCount
            ? `${filtered.length}/${allCount}`
            : String(filtered.length),
      ),
    );
    head.addEventListener('click', () => {
      if (kind === 'local') {
        this.localCollapsed = !this.localCollapsed;
      } else {
        this.remoteCollapsed = !this.remoteCollapsed;
      }
      this.render();
    });
    panel.append(head);
    if (collapsed) {
      return panel;
    }

    const list = h('div', 'branches-list');
    list.dataset.kind = kind;
    if (allCount === 0) {
      list.append(this.buildPanelEmpty(kind));
    } else if (filtered.length === 0) {
      list.append(
        h('div', 'branches-empty', this.tr('branches.empty.filtered')),
      );
    } else if (kind === 'local') {
      for (const branch of localFiltered) {
        list.append(this.buildLocalRow(branch, active));
      }
    } else {
      for (const branch of remoteFiltered) {
        list.append(this.buildRemoteRow(branch, active));
      }
    }
    panel.append(list);
    return panel;
  }

  private buildPanelEmpty(kind: 'local' | 'remote'): HTMLElement {
    const empty = h('div', 'branches-empty');
    empty.append(icon('branch', 'branches-empty-inline-icon'));
    empty.append(
      h('span', '', this.tr(kind === 'local' ? 'branches.empty.local' : 'branches.empty.remote')),
    );
    return empty;
  }

  private buildLocalRow(branch: LocalBranchInfo, active: BranchRepoState): HTMLElement {
    const target: BranchCheckoutTarget = { kind: 'local', name: branch.name };
    const row = h('div', `branch-row local${branch.current ? ' current' : ''}`);
    row.dataset.name = branch.name;
    row.dataset.current = branch.current ? 'true' : 'false';
    const tips = [branch.name];
    if (branch.upstream) {
      tips.push(this.tr('branches.upstream', { upstream: branch.upstream }));
    }
    if (branch.subject) {
      tips.push(branch.subject);
    }
    row.title = tips.join('\n');

    const iconWrap = h('span', 'branch-icon');
    iconWrap.append(icon(branch.current ? 'check' : 'branch'));
    row.append(iconWrap);

    const name = h('span', 'branch-name', branch.name);
    name.title = branch.name;
    row.append(name);
    if (branch.current) {
      row.append(h('span', 'branch-badge current', this.tr('branches.current')));
    }

    const meta = h('span', 'branch-meta');
    if (branch.upstream) {
      const upstream = h('span', 'branch-upstream', branch.upstream);
      upstream.title = this.tr('branches.upstream', { upstream: branch.upstream });
      meta.append(upstream);
    }
    if (branch.gone) {
      meta.append(h('span', 'branch-track-item gone', this.tr('branches.upstream.gone')));
    } else {
      if (branch.ahead > 0) {
        const ahead = h('span', 'branch-track-item ahead', `↑${branch.ahead}`);
        ahead.title = this.tr('branches.ahead', { count: branch.ahead });
        meta.append(ahead);
      }
      if (branch.behind > 0) {
        const behind = h('span', 'branch-track-item behind', `↓${branch.behind}`);
        behind.title = this.tr('branches.behind', { count: branch.behind });
        meta.append(behind);
      }
    }
    if (meta.childNodes.length === 0 && branch.subject) {
      const subject = h('span', 'branch-subject', branch.subject);
      subject.title = branch.subject;
      meta.append(subject);
    }
    row.append(meta);

    if (!branch.current) {
      row.append(
        this.buildCheckoutButton(
          active.root,
          target,
          branch.name,
          this.tr('branches.checkout.tip'),
        ),
      );
      row.addEventListener('dblclick', () => {
        if (this.pendingCheckout) return;
        this.startCheckout(active.root, target, 'direct');
      });
    }
    return row;
  }

  private buildCheckoutButton(
    repoRoot: string,
    target: BranchCheckoutTarget,
    targetName: string,
    tooltip: string,
  ): HTMLButtonElement {
    const pending = Boolean(this.pendingCheckout);
    const thisPending = this.isTargetPending(target);
    const checkout = h('button', 'branch-checkout-btn');
    checkout.type = 'button';
    checkout.dataset.action = 'checkout';
    checkout.dataset.name = targetName;
    checkout.disabled = pending;
    if (thisPending) {
      checkout.classList.add('busy');
      checkout.append(spinner('branches-spinner'));
      checkout.title = this.tr('branches.checkout.busy');
      checkout.setAttribute('aria-label', this.tr('branches.checkout.busy'));
    } else {
      checkout.append(icon('arrow-right'));
      checkout.title = tooltip;
      checkout.setAttribute('aria-label', this.tr('branches.checkout.aria', { branch: targetName }));
    }
    checkout.addEventListener('click', (event) => {
      event.stopPropagation();
      this.startCheckout(repoRoot, target, 'direct');
    });
    return checkout;
  }

  private buildRemoteRow(branch: RemoteBranchInfo, active: BranchRepoState): HTMLElement {
    const target: BranchCheckoutTarget = {
      kind: 'remote',
      remote: branch.remote,
      branch: branch.branch,
    };
    const row = h('div', `branch-row remote${branch.currentUpstream ? ' upstream' : ''}`);
    row.dataset.name = branch.displayName;
    row.dataset.remote = branch.remote;
    row.dataset.branch = branch.branch;
    row.title = branch.subject ? `${branch.displayName}\n${branch.subject}` : branch.displayName;

    const iconWrap = h('span', 'branch-icon');
    iconWrap.append(icon('branch'));
    row.append(iconWrap);

    const name = h('span', 'branch-name', branch.displayName);
    name.title = branch.displayName;
    row.append(name);
    if (branch.currentUpstream) {
      row.append(h('span', 'branch-badge upstream', this.tr('branches.upstreamCurrent')));
    }

    const meta = h('span', 'branch-meta');
    if (branch.subject) {
      const subject = h('span', 'branch-subject', branch.subject);
      subject.title = branch.subject;
      meta.append(subject);
    }
    row.append(meta);

    row.append(
      this.buildCheckoutButton(
        active.root,
        target,
        branch.displayName,
        branch.localExists
          ? this.tr('branches.checkout.existingLocal')
          : this.tr('branches.checkout.tip'),
      ),
    );
    row.addEventListener('dblclick', () => {
      if (this.pendingCheckout) return;
      this.startCheckout(active.root, target, 'direct');
    });
    return row;
  }

  private buildFooter(): HTMLElement {
    const footer = h('div', 'branches-footer');
    footer.append(h('span', 'branches-hint', this.tr('branches.footer.hint')));
    return footer;
  }

  private buildConflictModal(modal: ConflictModal): HTMLElement {
    const busy = Boolean(this.pendingCheckout);
    const backdrop = h('div', 'branches-modal-backdrop');
    const card = h('div', 'branches-modal-card branches-conflict-card');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    card.append(h('h2', 'branches-modal-title', this.tr('branches.conflict.title')));
    card.append(
      h(
        'p',
        'branches-modal-message',
        this.tr('branches.conflict.message', { branch: targetLabel(modal.target) }),
      ),
    );
    if (modal.conflicts.length > 0) {
      const list = h('div', 'branches-conflict-list');
      for (const file of modal.conflicts) {
        const item = h('div', 'branches-conflict-item');
        item.append(icon('warning', 'branches-conflict-icon'));
        item.append(h('span', 'branches-conflict-path', file));
        list.append(item);
      }
      card.append(list);
    }
    const hints = h('div', 'branches-modal-hints');
    hints.append(h('div', 'branches-hint-line', this.tr('branches.conflict.smartHint')));
    hints.append(h('div', 'branches-hint-line danger', this.tr('branches.conflict.forceHint')));
    card.append(hints);
    if (modal.error) {
      card.append(h('div', 'branches-modal-error', modal.error));
    }
    const footer = h('div', 'branches-modal-footer');
    if (busy) {
      const busyWrap = h('span', 'branches-modal-busy');
      busyWrap.append(spinner('branches-spinner'), h('span', '', this.tr('branches.conflict.busy')));
      footer.append(busyWrap);
    }
    const cancel = button('btn-secondary', this.tr('branches.conflict.cancel'), {
      id: 'branches-conflict-cancel',
      disabled: busy,
      onClick: () => {
        if (this.pendingCheckout) return;
        this.modal = null;
        this.pendingFocus = { id: 'branches-filter' };
        this.render();
      },
    });
    const force = button('btn-danger', this.tr('branches.conflict.force'), {
      id: 'branches-conflict-force',
      title: this.tr('branches.conflict.forceHint'),
      disabled: busy,
      onClick: () => this.startCheckout(modal.repoRoot, modal.target, 'force'),
    });
    const smart = button('btn-primary', this.tr('branches.conflict.smart'), {
      id: 'branches-conflict-smart',
      title: this.tr('branches.conflict.smartHint'),
      disabled: busy,
      onClick: () => this.startCheckout(modal.repoRoot, modal.target, 'smart'),
    });
    footer.append(cancel, h('div', 'spacer'), force, smart);
    card.append(footer);
    backdrop.append(card);
    return backdrop;
  }

  private buildBlockedModal(modal: BlockedModal): HTMLElement {
    const backdrop = h('div', 'branches-modal-backdrop');
    const card = h('div', 'branches-modal-card branches-blocked-card');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    card.append(h('h2', 'branches-modal-title', this.tr('branches.blocked.title')));
    card.append(
      h(
        'p',
        'branches-modal-message',
        this.tr('branches.blocked.message', {
          operation: this.operationLabel(modal.operation),
          branch: targetLabel(modal.target),
        }),
      ),
    );
    const footer = h('div', 'branches-modal-footer');
    const close = button('btn-secondary', this.tr('branches.blocked.close'), {
      id: 'branches-blocked-close',
      onClick: () => {
        this.modal = null;
        this.pendingFocus = { id: 'branches-filter' };
        this.render();
      },
    });
    const resolve = button('btn-primary', this.tr('branches.blocked.resolve'), {
      id: 'branches-open-conflicts',
      onClick: () => {
        postToHost({
          type: 'resolveConflicts',
          repoRoot: modal.repoRoot,
        } satisfies BranchesToHost);
        this.modal = null;
        this.render();
      },
    });
    footer.append(close, h('div', 'spacer'), resolve);
    card.append(footer);
    backdrop.append(card);
    return backdrop;
  }

  private onKeyDown(event: KeyboardEvent): void {
    if (this.modal) {
      if (event.key === 'Escape' && !this.pendingCheckout) {
        event.preventDefault();
        event.stopPropagation();
        this.modal = null;
        this.pendingFocus = { id: 'branches-filter' };
        this.render();
        return;
      }
      if (event.key === 'Escape' && isPopoverOpen()) {
        event.preventDefault();
      }
      return;
    }
    if (event.key === 'Escape' && this.filterOpen) {
      event.preventDefault();
      event.stopPropagation();
      if (this.filter) {
        this.filter = '';
        this.pendingFocus = { id: 'branches-filter', select: true };
      } else {
        this.filterOpen = false;
      }
      this.render();
    }
  }
}

const app = new BranchesApp();
app.start();

import './styles/base.css';
import './styles/conflicts.css';
import {
  createTranslator,
  translateCount,
  type Locale,
  type MessageKey,
  type Translator,
} from '../shared/i18n';
import type {
  ConflictFileInfo,
  ConflictsState,
  ConflictsToWebview,
  FileStatusKind,
  OperationSummary,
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
  richTemplate,
  showToast,
  vscodeApi,
  type MenuEntry,
} from './common';
import { iconSvg } from './icons';

interface PersistedUi {
  showResolved: boolean;
  showPaths: boolean;
  showBadges: boolean;
  collapsed: { unresolved: boolean; resolved: boolean };
}

interface UiState {
  locale: Locale;
  t: Translator;
  state: ConflictsState;
  initialized: boolean;
  showResolved: boolean;
  showPaths: boolean;
  showBadges: boolean;
  collapsed: { unresolved: boolean; resolved: boolean };
  selectedPath: string | null;
  visibleRows: Array<{ path: string; resolved: boolean }>;
}

const defaultState: ConflictsState = {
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

const ui: UiState = {
  locale: 'en',
  t: createTranslator('en'),
  state: defaultState,
  initialized: false,
  showResolved: true,
  showPaths: true,
  showBadges: true,
  collapsed: { unresolved: false, resolved: false },
  selectedPath: null,
  visibleRows: [],
};

let root: HTMLElement;

function tr(key: MessageKey, params?: Record<string, string | number>): string {
  return ui.t(key, params);
}

function abortLabel(kind: string): string {
  const key = `host.operation.abortLabel.${kind}` as MessageKey;
  const value = tr(key);
  return value === key ? tr('host.operation.abortLabel.generic') : value;
}

function operationName(kind: string): string {
  const key = `host.operation.${kind}` as MessageKey;
  const value = tr(key);
  return value === key ? tr('host.operation.generic') : value;
}

function statusLabel(kind: FileStatusKind): string {
  return tr(`conflicts.status.${kind}` as MessageKey);
}

function allFiles(): ConflictFileInfo[] {
  return [...ui.state.unresolved, ...ui.state.resolved];
}

function isSelectedResolved(): boolean {
  if (!ui.selectedPath) {
    return false;
  }
  return ui.state.resolved.some((f) => f.path === ui.selectedPath);
}

function persistUi(): void {
  const prefs: PersistedUi = {
    showResolved: ui.showResolved,
    showPaths: ui.showPaths,
    showBadges: ui.showBadges,
    collapsed: { ...ui.collapsed },
  };
  vscodeApi().setState(prefs);
}

function restoreUi(): void {
  const saved = vscodeApi().getState<Partial<PersistedUi>>();
  if (!saved || typeof saved !== 'object') {
    return;
  }
  if (typeof saved.showResolved === 'boolean') ui.showResolved = saved.showResolved;
  if (typeof saved.showPaths === 'boolean') ui.showPaths = saved.showPaths;
  if (typeof saved.showBadges === 'boolean') ui.showBadges = saved.showBadges;
  if (saved.collapsed && typeof saved.collapsed === 'object') {
    ui.collapsed.unresolved = Boolean(saved.collapsed.unresolved);
    ui.collapsed.resolved = Boolean(saved.collapsed.resolved);
  }
}

function ensureSelection(): void {
  const files = allFiles();
  if (!ui.selectedPath || !files.some((f) => f.path === ui.selectedPath)) {
    ui.selectedPath =
      ui.state.unresolved[0]?.path ?? ui.state.resolved[0]?.path ?? null;
  }
}

function summaryTemplate(summary: OperationSummary): { template: string; values: Record<string, string> } | null {
  switch (summary.type) {
    case 'merge':
      return {
        template: tr('summary.merging', { theirs: '{theirs}', ours: '{ours}' }),
        values: { theirs: summary.theirs, ours: summary.ours },
      };
    case 'rebase':
      return {
        template: tr('summary.rebasing', { branch: '{branch}', onto: '{onto}' }),
        values: { branch: summary.branch, onto: summary.onto },
      };
    case 'cherryPick':
      return {
        template: tr('summary.cherryPicking', { commit: '{commit}', branch: '{branch}' }),
        values: { commit: summary.commit, branch: summary.branch },
      };
    case 'revert':
      return {
        template: tr('summary.reverting', { commit: '{commit}', branch: '{branch}' }),
        values: { commit: summary.commit, branch: summary.branch },
      };
    case 'am':
      return {
        template: tr('summary.applyingPatch', { patch: '{patch}', branch: '{branch}' }),
        values: { patch: summary.patch, branch: summary.branch },
      };
    case 'generic':
      return {
        template: tr('summary.generic', { branch: '{branch}' }),
        values: { branch: summary.branch },
      };
    case 'none':
      return null;
  }
}

function windowTitle(text: string): HTMLElement {
  const bar = h('div', 'window-title');
  bar.append(h('span', 'window-title-text', text));
  return bar;
}

function updateFooterButtons(footer: HTMLElement): void {
  const finish = footer.querySelector<HTMLButtonElement>('#conflicts-finish');
  const resolveBtn = footer.querySelector<HTMLButtonElement>('#conflicts-resolve');
  if (finish) {
    finish.disabled = !ui.state.canFinish;
    finish.title = ui.state.canFinish ? '' : tr('conflicts.finishDisabledHint');
  }
  if (resolveBtn) {
    const canResolve = Boolean(ui.selectedPath && !isSelectedResolved());
    resolveBtn.disabled = !canResolve;
  }
}

function selectPath(path: string | null, footer?: HTMLElement): void {
  ui.selectedPath = path;
  document.querySelectorAll<HTMLElement>('.file-row').forEach((row) => {
    row.classList.toggle('selected', row.dataset.path === path);
    row.setAttribute('aria-selected', row.dataset.path === path ? 'true' : 'false');
  });
  const footerEl = footer ?? document.querySelector<HTMLElement>('.conflicts-footer');
  if (footerEl) {
    updateFooterButtons(footerEl);
  }
}

function openRowMenu(x: number, y: number, file: ConflictFileInfo, resolved: boolean): void {
  const entries: MenuEntry[] = [];
  if (!resolved) {
    entries.push(
      {
        label: tr('conflicts.menu.resolveManually'),
        icon: 'edit',
        onClick: () => postToHost({ type: 'resolveManually', path: file.path }),
      },
      {
        label: tr('conflicts.menu.acceptYours'),
        icon: 'check',
        onClick: () => postToHost({ type: 'acceptSide', path: file.path, side: 'left' }),
      },
      {
        label: tr('conflicts.menu.acceptTheirs'),
        icon: 'check',
        onClick: () => postToHost({ type: 'acceptSide', path: file.path, side: 'right' }),
      },
    );
  } else {
    entries.push({
      label: tr('conflicts.menu.revert'),
      icon: 'revert',
      onClick: () => postToHost({ type: 'revertResolution', path: file.path }),
    });
  }
  entries.push(
    'separator',
    {
      label: tr('conflicts.menu.openFile'),
      icon: 'edit',
      onClick: () => postToHost({ type: 'openFile', path: file.path }),
    },
    {
      label: tr('conflicts.menu.reveal'),
      icon: 'external',
      onClick: () => postToHost({ type: 'openFile', path: file.path, reveal: true }),
    },
  );
  openPopover({ point: { x, y }, content: buildMenu(entries), className: 'context-menu' });
}

function openViewMenu(anchor: HTMLElement): void {
  const toggle = (apply: () => void) => {
    apply();
    persistUi();
    closePopover();
    render();
  };
  const entries: MenuEntry[] = [
    {
      label: tr('conflicts.showResolved'),
      checked: ui.showResolved,
      onClick: () => toggle(() => (ui.showResolved = !ui.showResolved)),
    },
    {
      label: tr('conflicts.showPaths'),
      checked: ui.showPaths,
      onClick: () => toggle(() => (ui.showPaths = !ui.showPaths)),
    },
    {
      label: tr('conflicts.showBadges'),
      checked: ui.showBadges,
      onClick: () => toggle(() => (ui.showBadges = !ui.showBadges)),
    },
  ];
  if (ui.state.operation.canAbort) {
    entries.push('separator', {
      label: abortLabel(ui.state.operation.kind),
      icon: 'error',
      danger: true,
      onClick: () => postToHost({ type: 'abort' }),
    });
  }
  openPopover({ anchor, align: 'right', content: buildMenu(entries), className: 'view-menu', minWidth: 240 });
}

function buildSummary(): HTMLElement {
  const wrap = h('div', 'op-summary');
  const info = summaryTemplate(ui.state.operation.summary);
  if (info) {
    wrap.append(richTemplate(info.template, info.values));
  }
  return wrap;
}

function buildSectionHeader(
  kind: 'unresolved' | 'resolved',
  count: number,
): HTMLElement {
  const collapsed = ui.collapsed[kind];
  const header = h('button', 'section-head');
  header.type = 'button';
  header.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
  header.append(icon(collapsed ? 'chevron-right' : 'chevron-down', 'section-chevron'));
  if (kind === 'unresolved') {
    header.append(icon('x', 'section-icon danger'));
  } else {
    header.append(icon('check', 'section-icon success'));
  }
  header.append(h('span', 'section-title', tr(kind === 'unresolved' ? 'conflicts.unresolved' : 'conflicts.resolved')));
  header.append(h('span', 'section-count', translateCount(ui.locale, 'conflicts.fileCount', count)));
  header.addEventListener('click', () => {
    ui.collapsed[kind] = !ui.collapsed[kind];
    persistUi();
    render();
  });
  return header;
}

function buildRow(file: ConflictFileInfo, resolved: boolean, footer: HTMLElement): HTMLElement {
  const selected = ui.selectedPath === file.path;
  const row = h('div', `file-row${resolved ? ' resolved' : ''}${selected ? ' selected' : ''}`);
  row.dataset.path = file.path;
  row.setAttribute('role', 'row');
  row.setAttribute('aria-selected', selected ? 'true' : 'false');
  row.tabIndex = -1;

  row.addEventListener('click', () => selectPath(file.path));
  row.addEventListener('dblclick', () => {
    if (resolved) {
      postToHost({ type: 'openFile', path: file.path });
    } else {
      postToHost({ type: 'resolveManually', path: file.path });
    }
  });
  row.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    selectPath(file.path);
    openRowMenu(event.clientX, event.clientY, file, resolved);
  });

  // File column
  const fileCell = h('div', 'cell file-cell');
  fileCell.append(icon('file-conflict', 'file-type-icon'));
  fileCell.append(h('span', 'file-name', file.name));
  if (ui.showBadges && (file.hasProgress || file.resolved)) {
    fileCell.append(
      h('span', 'conflict-badge', `${file.resolvedConflicts}/${file.totalConflicts}`),
    );
  }
  if (file.binary) {
    fileCell.append(h('span', 'kind-badge', tr('conflicts.binaryBadge')));
  }
  if (ui.showPaths && file.directory) {
    fileCell.append(h('span', 'file-dir', file.directory));
  }
  row.append(fileCell);

  // Yours column
  const yoursCell = h('div', 'cell side-cell');
  yoursCell.append(h('span', 'status-text', statusLabel(file.leftStatus)));
  if (!resolved) {
    const accept = button('btn-secondary row-action row-accept', tr('conflicts.accept'), {
      onClick: () => postToHost({ type: 'acceptSide', path: file.path, side: 'left' }),
    });
    accept.dataset.side = 'left';
    yoursCell.append(accept);
  }
  row.append(yoursCell);

  // Theirs column
  const theirsCell = h('div', 'cell side-cell');
  theirsCell.append(h('span', 'status-text', statusLabel(file.rightStatus)));
  if (!resolved) {
    const accept = button('btn-secondary row-action row-accept', tr('conflicts.accept'), {
      onClick: () => postToHost({ type: 'acceptSide', path: file.path, side: 'right' }),
    });
    accept.dataset.side = 'right';
    theirsCell.append(accept);
  } else {
    const revert = button('btn-secondary row-action row-revert', tr('conflicts.revert'), {
      icon: 'revert',
      title: tr('conflicts.revertAction'),
      onClick: () => postToHost({ type: 'revertResolution', path: file.path }),
    });
    theirsCell.append(revert);
  }
  row.append(theirsCell);
  void footer;
  return row;
}

function buildEmptyState(): HTMLElement {
  const wrap = h('div', 'empty-state');
  wrap.append(icon('success', 'empty-icon success'));
  wrap.append(h('div', 'empty-title', tr('conflicts.empty.title')));
  wrap.append(h('div', 'empty-body', tr('conflicts.empty.body')));
  return wrap;
}

function buildCompleteBanner(): HTMLElement {
  const banner = h('div', 'complete-banner');
  banner.setAttribute('role', 'status');
  banner.append(icon('success', 'complete-icon success'));
  const text = h('div', 'complete-text');
  text.append(h('div', 'complete-title', tr('conflicts.completeTitle')));
  const opName = operationName(ui.state.operation.kind);
  text.append(h('div', 'complete-body', tr('conflicts.completeBody', { operation: opName })));
  banner.append(text);
  return banner;
}

function render(): void {
  closePopover();
  ensureSelection();
  clear(root);
  const app = h('div', 'app conflicts-app');
  app.append(windowTitle(tr('conflicts.title')));

  const body = h('div', 'conflicts-body');
  body.append(buildSummary());

  // Action row: Resolve All Simple Conflicts + view options (eye)
  const actions = h('div', 'conflicts-actions');
  const resolveSimple = button('btn-secondary resolve-simple-btn', tr('conflicts.resolveAllSimple'), {
    icon: 'wand',
    id: 'resolve-simple',
    disabled: !ui.state.canResolveAllSimple,
    onClick: () => postToHost({ type: 'resolveAllSimple' }),
  });
  actions.append(resolveSimple);
  actions.append(h('div', 'spacer'));
  const eyeBtn = h('button', 'icon-btn eye-btn');
  eyeBtn.type = 'button';
  eyeBtn.id = 'view-options';
  eyeBtn.title = tr('conflicts.viewOptions');
  eyeBtn.setAttribute('aria-label', tr('conflicts.viewOptions'));
  eyeBtn.setAttribute('aria-haspopup', 'menu');
  eyeBtn.innerHTML = `${iconSvg('eye')}${iconSvg('chevron-down', 'eye-chevron')}`;
  eyeBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    openViewMenu(eyeBtn);
  });
  actions.append(eyeBtn);
  body.append(actions);

  // Conflict table
  const table = h('div', 'conflict-table');
  const head = h('div', 'table-head');
  head.append(h('div', 'head-cell head-file'));
  const yoursLabel =
    ui.state.operation.leftLabel || tr('conflicts.yoursShort');
  const theirsLabel =
    ui.state.operation.rightLabel || tr('conflicts.theirsShort');
  head.append(h('div', 'head-cell head-side', tr('conflicts.yours', { label: yoursLabel })));
  head.append(h('div', 'head-cell head-side', tr('conflicts.theirs', { label: theirsLabel })));
  table.append(head);

  const footer = h('div', 'conflicts-footer');
  const visibleRows: Array<{ path: string; resolved: boolean }> = [];

  const state = ui.state;
  if (state.unresolved.length > 0) {
    table.append(buildSectionHeader('unresolved', state.unresolved.length));
    if (!ui.collapsed.unresolved) {
      for (const file of state.unresolved) {
        table.append(buildRow(file, false, footer));
        visibleRows.push({ path: file.path, resolved: false });
      }
    }
  } else if (state.resolved.length > 0 || state.operation.kind !== 'none') {
    table.append(buildCompleteBanner());
  } else {
    table.append(buildEmptyState());
  }

  if (ui.showResolved && state.resolved.length > 0) {
    table.append(buildSectionHeader('resolved', state.resolved.length));
    if (!ui.collapsed.resolved) {
      for (const file of state.resolved) {
        table.append(buildRow(file, true, footer));
        visibleRows.push({ path: file.path, resolved: true });
      }
    }
  }
  ui.visibleRows = visibleRows;
  body.append(table);
  app.append(body);

  // Footer
  footer.append(
    button('btn-secondary', tr('conflicts.close'), {
      id: 'conflicts-close',
      onClick: () => postToHost({ type: 'close' }),
    }),
  );
  const finishBtn = button('btn-secondary', tr('conflicts.acceptAndFinish'), {
    id: 'conflicts-finish',
    disabled: !state.canFinish,
    title: state.canFinish ? '' : tr('conflicts.finishDisabledHint'),
    onClick: () => postToHost({ type: 'acceptAndFinish' }),
  });
  footer.append(finishBtn);
  const resolveBtn = button('btn-primary', tr('conflicts.resolveManually'), {
    id: 'conflicts-resolve',
    disabled: !(ui.selectedPath && !isSelectedResolved()),
    onClick: () => {
      if (ui.selectedPath) {
        postToHost({ type: 'resolveManually', path: ui.selectedPath });
      }
    },
  });
  footer.append(resolveBtn);
  app.append(footer);

  root.append(app);
  updateFooterButtons(footer);
}

function handleKeyDown(event: KeyboardEvent): void {
  if (isPopoverOpen()) {
    return;
  }
  const target = event.target as HTMLElement | null;
  if (target && ['INPUT', 'TEXTAREA'].includes(target.tagName)) {
    return;
  }
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    if (ui.visibleRows.length === 0) {
      return;
    }
    event.preventDefault();
    const idx = ui.visibleRows.findIndex((r) => r.path === ui.selectedPath);
    const delta = event.key === 'ArrowDown' ? 1 : -1;
    const next = idx < 0 ? 0 : (idx + delta + ui.visibleRows.length) % ui.visibleRows.length;
    selectPath(ui.visibleRows[next].path);
  } else if (event.key === 'Enter') {
    if (!ui.selectedPath) {
      return;
    }
    event.preventDefault();
    if (isSelectedResolved()) {
      postToHost({ type: 'openFile', path: ui.selectedPath });
    } else {
      postToHost({ type: 'resolveManually', path: ui.selectedPath });
    }
  }
}

function handleHostMessage(message: ConflictsToWebview): void {
  switch (message.type) {
    case 'init':
      ui.locale = message.locale;
      ui.t = createTranslator(message.locale);
      ui.state = message.state;
      ui.initialized = true;
      restoreUi();
      if (!vscodeApi().getState()) {
        ui.showResolved = message.showResolvedFiles;
      }
      render();
      break;
    case 'update':
      ui.state = message.state;
      render();
      break;
    case 'locale':
      if (ui.locale !== message.locale) {
        ui.locale = message.locale;
        ui.t = createTranslator(message.locale);
        render();
      }
      break;
    case 'notice':
      showToast(message.notice.level, message.notice.message);
      break;
  }
}

function init(): void {
  root = document.getElementById('root') as HTMLElement;
  onHostMessage<ConflictsToWebview>(handleHostMessage);
  window.addEventListener('keydown', handleKeyDown);
  postToHost({ type: 'ready' });
}

init();

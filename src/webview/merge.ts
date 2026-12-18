import './styles/base.css';
import './styles/merge.css';
import {
  createTranslator,
  translateCount,
  type Locale,
  type MessageKey,
  type Translator,
} from '../shared/i18n';
import type {
  BlameInfo,
  FileStatusKind,
  MergeInitState,
  MergeToWebview,
  RevisionInfo,
  SideName,
} from '../shared/protocol';
import {
  MergeDocument,
  type CollapsedEntry,
  type DisplayRow,
  type LinePos,
  type MergeUnit,
} from '../core/mergeDocument';
import { isBlockResolved, type MergeBlock } from '../core/mergeEngine';
import {
  buildMenu,
  button,
  clear,
  closePopover,
  formatDate,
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
import { iconSvg, type IconName } from './icons';

interface DomSelection {
  anchor: LinePos;
  focus: LinePos;
}

interface UndoSnapshot {
  saved: ReturnType<MergeDocument['serialize']>;
  selection: DomSelection | null;
}

interface ScrollState {
  centerTop: number;
  centerLeft: number;
  leftTop: number;
  leftLeft: number;
  rightTop: number;
  rightLeft: number;
}

interface ShellEls {
  app: HTMLDivElement;
  work: HTMLDivElement;
  toolbar: HTMLDivElement;
  header: HTMLDivElement;
  leftPane: HTMLDivElement;
  rightPane: HTMLDivElement;
  centerScroll: HTMLDivElement;
  centerInner: HTMLDivElement;
  centerCode: HTMLDivElement;
  gutterLeft: HTMLDivElement;
  gutterRight: HTMLDivElement;
  leftCode: HTMLDivElement;
  rightCode: HTMLDivElement;
  summary: HTMLSpanElement;
  prevBtn: HTMLButtonElement;
  nextBtn: HTMLButtonElement;
  applyLeftBtn?: HTMLButtonElement;
  applyAllBtn?: HTMLButtonElement;
  applyRightBtn?: HTMLButtonElement;
  resolveSimpleBtn?: HTMLButtonElement;
  collapseBtn: HTMLButtonElement;
  settingsBtn: HTMLButtonElement;
  acceptLeftBtn?: HTMLButtonElement;
  acceptRightBtn?: HTMLButtonElement;
  saveBtn?: HTMLButtonElement;
  applyBtn?: HTMLButtonElement;
}

interface BinaryEls {
  app: HTMLDivElement;
  leftOption: HTMLButtonElement;
  rightOption: HTMLButtonElement;
  status: HTMLSpanElement;
  applyBtn: HTMLButtonElement;
}

interface EditRange {
  start: LinePos;
  end: LinePos;
  collapsed: boolean;
}

interface PendingBlame {
  requestId: number;
  x: number;
  y: number;
}

const CONTEXT_LINES = 2;

function comparePos(a: LinePos, b: LinePos): number {
  if (a.unitIndex !== b.unitIndex) return a.unitIndex - b.unitIndex;
  if (a.lineIndex !== b.lineIndex) return a.lineIndex - b.lineIndex;
  return a.col - b.col;
}

function samePos(a: LinePos, b: LinePos): boolean {
  return a.unitIndex === b.unitIndex && a.lineIndex === b.lineIndex && a.col === b.col;
}

function splitTextLines(text: string): string[] {
  return text === '' ? [] : text.split('\n');
}

class MergeApp {
  private root!: HTMLElement;
  private locale: Locale = 'en';
  private t: Translator = createTranslator('en');
  private init: MergeInitState | null = null;
  private doc: MergeDocument | null = null;
  private isReview = false;

  private collapse = true;
  private syncScroll = true;
  private expandedRuns = new Set<string>();
  private activeBlockId: number | null = null;
  private binarySelection: SideName | null = null;
  private pendingBlame: PendingBlame | null = null;
  private blameSeq = 0;

  private els: ShellEls | null = null;
  private binaryEls: BinaryEls | null = null;

  private undoStack: UndoSnapshot[] = [];
  private redoStack: UndoSnapshot[] = [];
  private lastTypingAt = 0;
  private composing = false;

  // -------------------------------------------------------------------------
  // Setup / host messaging
  // -------------------------------------------------------------------------

  start(): void {
    this.root = document.getElementById('root') as HTMLElement;
    onHostMessage<MergeToWebview>((message) => this.onHostMessage(message));
    window.addEventListener('keydown', (event) => this.onGlobalKeyDown(event));
    postToHost({ type: 'ready' });
  }

  private onHostMessage(message: MergeToWebview): void {
    switch (message.type) {
      case 'init':
        this.handleInit(message.state);
        break;
      case 'locale':
        this.handleLocale(message.locale);
        break;
      case 'notice':
        showToast(message.notice.level, message.notice.message);
        break;
      case 'blameResult':
        this.handleBlameResult(message.requestId, message.info, message.error);
        break;
    }
  }

  private handleInit(state: MergeInitState): void {
    this.init = state;
    this.locale = state.locale;
    this.t = createTranslator(state.locale);
    this.collapse = state.options.collapseUnchangedFragments;
    this.syncScroll = state.options.synchronizeScrolling;
    this.expandedRuns.clear();
    this.activeBlockId = null;
    this.undoStack = [];
    this.redoStack = [];
    this.lastTypingAt = 0;
    this.composing = false;
    this.pendingBlame = null;
    this.binarySelection = null;
    this.isReview = state.mode === 'review';
    this.doc = null;
    this.els = null;
    this.binaryEls = null;

    if (state.binary) {
      this.buildUi();
      return;
    }
    const baseLines = splitTextLines(state.baseText);
    const leftLines = splitTextLines(state.leftText);
    const rightLines = splitTextLines(state.rightText);
    const doc = new MergeDocument(baseLines, leftLines, rightLines, {
      autoApplyNonConflicting: state.options.autoApplyNonConflicting,
      reviewResultFromBase: this.isReview,
    });
    if (state.savedState && !this.isReview) {
      doc.restore(state.savedState);
    }
    this.doc = doc;
    this.buildUi();
  }

  private handleLocale(locale: Locale): void {
    if (!this.init || this.locale === locale) {
      this.locale = locale;
      this.t = createTranslator(locale);
      return;
    }
    this.locale = locale;
    this.t = createTranslator(locale);
    if (this.init.binary) {
      this.buildUi();
      return;
    }
    if (!this.doc || !this.els) {
      this.buildUi();
      return;
    }
    if (this.isReview) {
      const scroll = this.captureScrollState();
      this.buildUi();
      this.renderAll(null, { scroll });
      return;
    }
    this.syncActiveCellFromDom();
    const selection = this.captureSelection();
    const hadFocus = document.activeElement === this.els.centerCode;
    const scroll = this.captureScrollState();
    this.buildUi();
    this.renderAll(selection, { focusEditor: hadFocus, scroll });
  }

  private buildUi(): void {
    if (!this.init) {
      return;
    }
    if (this.init.binary) {
      this.buildBinaryShell();
    } else {
      this.buildTextShell();
      this.renderAll(null);
    }
  }

  // -------------------------------------------------------------------------
  // Translations and helpers
  // -------------------------------------------------------------------------

  private tr(key: MessageKey, params?: Record<string, string | number>): string {
    return this.t(key, params);
  }

  private tc(base: string, count: number): string {
    return translateCount(this.locale, base, count);
  }

  private statusLabel(kind: FileStatusKind): string {
    return this.tr(`conflicts.status.${kind}` as MessageKey);
  }

  // -------------------------------------------------------------------------
  // Binaries
  // -------------------------------------------------------------------------

  private buildBinaryShell(): void {
    const init = this.init!;
    if (this.isReview) {
      this.buildBinaryReviewShell(init);
      return;
    }
    closePopover();
    clear(this.root);
    const app = h('div', 'app merge-app binary-app');
    app.append(this.windowTitle(this.tr('merge.title', { path: init.absolutePath })));

    const body = h('div', 'binary-body');
    const card = h('div', 'binary-card');
    card.append(icon('warning', 'binary-icon warning'));
    card.append(h('h2', 'binary-title', this.tr('merge.binary.title')));
    card.append(h('p', 'binary-text', this.tr('merge.binary.body')));

    const options = h('div', 'binary-options');
    const makeOption = (side: SideName): HTMLButtonElement => {
      const option = h('button', 'binary-option');
      option.type = 'button';
      const labelKey: MessageKey = side === 'left' ? 'merge.binary.left' : 'merge.binary.right';
      const label = this.tr(labelKey, {
        label: side === 'left' ? init.leftInfo.label : init.rightInfo.label,
      });
      option.append(icon(side === 'left' ? 'double-right' : 'double-left', 'binary-option-icon'));
      const textWrap = h('span', 'binary-option-text');
      textWrap.append(h('span', 'binary-option-title', label));
      textWrap.append(
        h(
          'span',
          'binary-option-sub',
          this.statusLabel(side === 'left' ? init.leftStatus : init.rightStatus),
        ),
      );
      option.append(textWrap);
      option.addEventListener('click', () => {
        this.binarySelection = side;
        this.updateBinaryChrome();
      });
      return option;
    };
    const leftOption = makeOption('left');
    const rightOption = makeOption('right');
    options.append(leftOption, rightOption);
    card.append(options);
    body.append(card);
    app.append(body);

    const footer = h('div', 'merge-footer');
    const status = h('span', 'binary-status');
    footer.append(status);
    footer.append(h('div', 'spacer'));
    const applyBtn = button('btn-primary', this.tr('merge.applyChanges'), {
      id: 'merge-apply',
      onClick: () => {
        if (this.binarySelection) {
          postToHost({ type: 'applyBinary', side: this.binarySelection });
        }
      },
    });
    footer.append(applyBtn);
    app.append(footer);
    this.root.append(app);
    this.els = null;
    this.binaryEls = { app, leftOption, rightOption, status, applyBtn };
    this.updateBinaryChrome();
  }

  private buildBinaryReviewShell(init: MergeInitState): void {
    closePopover();
    clear(this.root);
    const app = h('div', 'app merge-app binary-app review-mode');
    app.append(this.windowTitle(this.tr('merge.review.title', { path: init.path })));
    const body = h('div', 'binary-body');
    const card = h('div', 'binary-card');
    card.append(icon('warning', 'binary-icon warning'));
    card.append(h('h2', 'binary-title', this.tr('merge.review.binaryTitle')));
    card.append(h('p', 'binary-text', this.tr('merge.review.binaryBody')));
    body.append(card);
    app.append(body);
    const footer = h('div', 'merge-footer');
    const footerLeft = h('div', 'footer-left');
    if (init.review) {
      footerLeft.append(this.reviewCommitSummary(init.review.shortHash, init.review.subject, init.review.commit));
    }
    footer.append(footerLeft, h('div', 'spacer'));
    footer.append(
      button('btn-secondary', this.tr('merge.review.close'), {
        id: 'merge-close',
        onClick: () => postToHost({ type: 'close' }),
      }),
    );
    app.append(footer);
    this.root.append(app);
    this.els = null;
    this.binaryEls = null;
  }

  private reviewCommitSummary(shortHash: string, subject: string, commit: string): HTMLSpanElement {
    const info = h('span', 'review-commit', `${shortHash} · ${subject}`);
    info.title = `${commit} ${subject}`;
    return info;
  }

  private updateBinaryChrome(): void {
    const els = this.binaryEls;
    if (!els) {
      return;
    }
    const selected = this.binarySelection;
    els.leftOption.classList.toggle('selected', selected === 'left');
    els.rightOption.classList.toggle('selected', selected === 'right');
    els.leftOption.setAttribute('aria-pressed', selected === 'left' ? 'true' : 'false');
    els.rightOption.setAttribute('aria-pressed', selected === 'right' ? 'true' : 'false');
    els.applyBtn.disabled = selected === null;
    if (selected === 'left') {
      els.status.textContent = `${this.tr('merge.binary.selectedLeft')} · ${this.tr('merge.binary.applyHint')}`;
    } else if (selected === 'right') {
      els.status.textContent = `${this.tr('merge.binary.selectedRight')} · ${this.tr('merge.binary.applyHint')}`;
    } else {
      els.status.textContent = this.tr('merge.binary.pending');
    }
  }

  // -------------------------------------------------------------------------
  // Text mode shell
  // -------------------------------------------------------------------------

  private windowTitle(text: string): HTMLElement {
    const bar = h('div', 'window-title');
    const span = h('span', 'window-title-text', text);
    span.title = text;
    bar.append(span);
    return bar;
  }

  private linkButton(
    iconName: IconName,
    label: string,
    title: string,
    onClick: () => void,
    id?: string,
  ): HTMLButtonElement {
    const btn = h('button', 'link-btn');
    btn.type = 'button';
    if (id) btn.id = id;
    btn.title = title;
    btn.append(icon(iconName));
    btn.append(h('span', 'btn-label', label));
    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      onClick();
    });
    return btn;
  }

  private buildTextShell(): void {
    const init = this.init!;
    const review = this.isReview;
    closePopover();
    clear(this.root);
    const app = h('div', `app merge-app${review ? ' review-mode' : ''}`);
    const title = this.windowTitle(
      this.tr(review ? 'merge.review.title' : 'merge.title', { path: init.absolutePath }),
    );
    app.append(title);

    const main = h('div', 'merge-main');

    // ---- Toolbar ----
    const toolbar = h('div', 'merge-toolbar');
    const prevBtn = iconButton('arrow-up', this.tr('merge.nav.prev'), () => this.navigateBlock(-1));
    const nextBtn = iconButton('arrow-down', this.tr('merge.nav.next'), () => this.navigateBlock(1));
    toolbar.append(prevBtn, nextBtn, h('span', 'toolbar-sep'));
    let applyLeftBtn: HTMLButtonElement | undefined;
    let applyAllBtn: HTMLButtonElement | undefined;
    let applyRightBtn: HTMLButtonElement | undefined;
    let resolveSimpleBtn: HTMLButtonElement | undefined;
    if (review) {
      toolbar.append(icon('merge', 'toolbar-leading-icon'));
      toolbar.append(h('span', 'toolbar-label', this.tr('merge.review.label')));
      toolbar.append(h('span', 'toolbar-sep'));
    } else {
      const applyIcon = icon('apply', 'toolbar-leading-icon');
      toolbar.append(applyIcon);
      toolbar.append(h('span', 'toolbar-label', this.tr('merge.applyLabel')));
      applyLeftBtn = this.linkButton(
        'double-right',
        this.tr('merge.applyLeft'),
        this.tr('merge.tip.applyLeft'),
        () => this.applyNonConflicting('left'),
        'apply-left',
      );
      applyAllBtn = this.linkButton(
        'double-all',
        this.tr('merge.applyAll'),
        this.tr('merge.tip.applyAll'),
        () => this.applyNonConflicting('all'),
        'apply-all',
      );
      applyRightBtn = this.linkButton(
        'double-left',
        this.tr('merge.applyRight'),
        this.tr('merge.tip.applyRight'),
        () => this.applyNonConflicting('right'),
        'apply-right',
      );
      toolbar.append(applyLeftBtn, applyAllBtn, applyRightBtn);
      resolveSimpleBtn = iconButton(
        'wand',
        this.tr('merge.tip.resolveSimple'),
        () => this.resolveAllSimple(),
        'magic-btn',
      );
      resolveSimpleBtn.id = 'magic-btn';
      toolbar.append(resolveSimpleBtn, h('span', 'toolbar-sep'));
    }
    const collapseBtn = iconButton(
      'collapse',
      this.tr('merge.tip.collapse'),
      () => this.toggleCollapse(),
      'collapse-btn',
    );
    collapseBtn.id = 'collapse-btn';
    const settingsBtn = iconButton('gear', this.tr('merge.tip.settings'), () =>
      this.openSettingsMenu(settingsBtn),
    );
    toolbar.append(collapseBtn, settingsBtn);
    toolbar.append(h('div', 'spacer'));
    const summary = h('span', 'merge-summary');
    toolbar.append(summary);
    main.append(toolbar);

    // ---- Header ----
    const header = this.buildTextHeader();
    main.append(header);

    // ---- Work area ----
    const work = h('div', 'merge-work');
    const leftPane = h('div', 'pane pane-left');
    const leftCode = h('div', 'pane-code');
    leftCode.id = 'left-code';
    leftPane.append(leftCode);
    const rightPane = h('div', 'pane pane-right');
    const rightCode = h('div', 'pane-code');
    rightCode.id = 'right-code';
    rightPane.append(rightCode);
    const centerScroll = h('div', 'center-scroll');
    const centerInner = h('div', 'center-inner');
    const gutterLeft = h('div', 'gutter gutter-left');
    gutterLeft.id = 'gutter-left';
    const gutterRight = h('div', 'gutter gutter-right');
    gutterRight.id = 'gutter-right';
    const centerCode = h('div', 'pane-code result-code');
    centerCode.id = 'center-code';
    centerCode.contentEditable = review ? 'false' : 'true';
    centerCode.spellcheck = false;
    centerCode.setAttribute('autocapitalize', 'off');
    centerCode.setAttribute('autocomplete', 'off');
    if (review) {
      centerCode.setAttribute('role', 'region');
      centerCode.setAttribute('aria-label', this.tr('merge.review.result'));
    } else {
      centerCode.setAttribute('role', 'textbox');
      centerCode.setAttribute('aria-multiline', 'true');
      centerCode.setAttribute('aria-label', this.tr('merge.result'));
    }
    centerInner.append(gutterLeft, centerCode, gutterRight);
    centerScroll.append(centerInner);
    work.append(leftPane, centerScroll, rightPane);
    main.append(work);

    // ---- Footer ----
    const footer = h('div', 'merge-footer');
    let acceptLeftBtn: HTMLButtonElement | undefined;
    let acceptRightBtn: HTMLButtonElement | undefined;
    let saveBtn: HTMLButtonElement | undefined;
    let applyBtn: HTMLButtonElement | undefined;
    if (review) {
      const footerLeft = h('div', 'footer-left');
      if (init.review) {
        footerLeft.append(
          this.reviewCommitSummary(init.review.shortHash, init.review.subject, init.review.commit),
        );
      }
      footer.append(footerLeft, h('div', 'spacer'));
      footer.append(
        button('btn-secondary', this.tr('merge.review.close'), {
          id: 'merge-close',
          onClick: () => postToHost({ type: 'close' }),
        }),
      );
    } else {
      acceptLeftBtn = button('btn-secondary', this.tr('merge.acceptLeft'), {
        id: 'accept-left',
        onClick: () => this.acceptAllConflicts('left'),
      });
      acceptRightBtn = button('btn-secondary', this.tr('merge.acceptRight'), {
        id: 'accept-right',
        onClick: () => this.acceptAllConflicts('right'),
      });
      const footerLeft = h('div', 'footer-left');
      footerLeft.append(acceptLeftBtn, acceptRightBtn);
      footer.append(footerLeft, h('div', 'spacer'));
      saveBtn = button('btn-secondary', this.tr('merge.saveAndClose'), {
        id: 'merge-save',
        onClick: () => this.saveAndClose(),
      });
      applyBtn = button('btn-primary', this.tr('merge.applyChanges'), {
        id: 'merge-apply',
        onClick: () => this.applyChanges(),
      });
      footer.append(saveBtn, applyBtn);
    }
    main.append(footer);

    app.append(main);
    this.root.append(app);

    const els: ShellEls = {
      app,
      work,
      toolbar,
      header,
      leftPane,
      rightPane,
      centerScroll,
      centerInner,
      centerCode,
      gutterLeft,
      gutterRight,
      leftCode,
      rightCode,
      summary,
      prevBtn,
      nextBtn,
      applyLeftBtn,
      applyAllBtn,
      applyRightBtn,
      resolveSimpleBtn,
      collapseBtn,
      settingsBtn,
      acceptLeftBtn,
      acceptRightBtn,
      saveBtn: saveBtn,
      applyBtn,
    };
    this.els = els;
    this.binaryEls = null;
    this.attachTextListeners(els);
    this.updateSyncClasses();
  }

  private buildTextHeader(): HTMLDivElement {
    const init = this.init!;
    const header = h('div', 'merge-header');
    const makeSide = (side: SideName): HTMLDivElement => {
      const wrap = h('div', `header-side header-${side}`);
      const info = side === 'left' ? init.leftInfo : init.rightInfo;
      const changes = h('div', 'changes-from');
      changes.append(icon('lock', 'lock-icon'));
      if (this.isReview) {
        const parentKey =
          side === 'left' ? 'merge.review.leftParent' : 'merge.review.rightParent';
        changes.append(h('span', 'changes-from-label', this.tr(parentKey)));
        changes.append(h('strong', 'changes-from-branch', info.label || 'HEAD'));
      } else {
        changes.append(h('span', 'changes-from-label', this.tr('merge.changesFrom')));
        changes.append(h('strong', 'changes-from-branch', info.label || 'HEAD'));
        const suffix = this.tr('merge.changesFromSuffix');
        if (suffix) {
          changes.append(h('span', 'changes-from-label', suffix));
        }
      }
      const detailsBtn = h('button', 'link-btn show-details');
      detailsBtn.type = 'button';
      detailsBtn.textContent = this.tr('merge.showDetails');
      detailsBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        this.openDetails(side, detailsBtn);
      });
      wrap.append(changes, detailsBtn);
      return wrap;
    };
    header.append(makeSide('left'));
    const center = h('div', 'header-center');
    center.append(
      h(
        'strong',
        'result-title',
        this.tr(this.isReview ? 'merge.review.result' : 'merge.result'),
      ),
    );
    center.append(h('span', 'result-path', init.path));
    header.append(center);
    header.append(makeSide('right'));
    return header;
  }

  private attachTextListeners(els: ShellEls): void {
    // Scroll synchronization: center scroll is the master when sync is enabled.
    els.centerScroll.addEventListener('scroll', () => {
      if (!this.syncScroll) {
        return;
      }
      els.leftPane.scrollTop = els.centerScroll.scrollTop;
      els.leftPane.scrollLeft = els.centerScroll.scrollLeft;
      els.rightPane.scrollTop = els.centerScroll.scrollTop;
      els.rightPane.scrollLeft = els.centerScroll.scrollLeft;
    });
    const forwardWheel = (event: WheelEvent) => {
      if (!this.syncScroll) {
        return;
      }
      event.preventDefault();
      const unit =
        event.deltaMode === 1
          ? 18
          : event.deltaMode === 2
            ? els.centerScroll.clientHeight
            : 1;
      els.centerScroll.scrollTop += event.deltaY * unit;
      els.centerScroll.scrollLeft += event.deltaX * unit;
    };
    els.leftPane.addEventListener('wheel', forwardWheel, { passive: false });
    els.rightPane.addEventListener('wheel', forwardWheel, { passive: false });

    if (!this.isReview) {
      // Gutter control delegation.
      const onGutterClick = (event: MouseEvent) => {
        const target = event.target as HTMLElement | null;
        const btn = target?.closest<HTMLButtonElement>('button.g-btn');
        if (!btn) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        const blockId = Number(btn.dataset.blockId);
        const side = btn.dataset.side as SideName;
        const action = btn.dataset.action as 'accept' | 'ignore';
        this.onControlClick(blockId, side, action);
      };
      els.gutterLeft.addEventListener('click', onGutterClick);
      els.gutterRight.addEventListener('click', onGutterClick);

      // Center code editing events.
      els.centerCode.addEventListener('beforeinput', (event) => this.onBeforeInput(event));
      els.centerCode.addEventListener('input', () => this.onEditorInput());
      els.centerCode.addEventListener('compositionstart', () => {
        this.composing = true;
        this.pushUndo(false);
      });
      els.centerCode.addEventListener('compositionend', () => {
        this.composing = false;
        this.onEditorInput();
      });
      els.centerCode.addEventListener('keydown', (event) => this.onEditorKeyDown(event));
      els.centerCode.addEventListener('copy', (event) => this.onCopy(event, false));
      els.centerCode.addEventListener('cut', (event) => this.onCopy(event, true));
      els.centerCode.addEventListener('paste', (event) => this.onPaste(event));
      els.centerCode.addEventListener('contextmenu', (event) => this.onContextMenu(event));
    }
    els.centerCode.addEventListener('click', (event) => {
      const target = (event.target as HTMLElement | null)?.closest<HTMLElement>(
        '.collapsed-cell[data-run-key]',
      );
      if (target?.dataset.runKey) {
        event.preventDefault();
        this.expandedRuns.add(target.dataset.runKey);
        this.renderAll(null);
      }
    });
  }

  private updateSyncClasses(): void {
    if (!this.els) return;
    this.els.work.classList.toggle('sync-off', !this.syncScroll);
  }

  // -------------------------------------------------------------------------
  // Rendering
  // -------------------------------------------------------------------------

  private captureScrollState(): ScrollState {
    const els = this.els;
    if (!els) {
      return { centerTop: 0, centerLeft: 0, leftTop: 0, leftLeft: 0, rightTop: 0, rightLeft: 0 };
    }
    return {
      centerTop: els.centerScroll.scrollTop,
      centerLeft: els.centerScroll.scrollLeft,
      leftTop: els.leftPane.scrollTop,
      leftLeft: els.leftPane.scrollLeft,
      rightTop: els.rightPane.scrollTop,
      rightLeft: els.rightPane.scrollLeft,
    };
  }

  private applyScrollState(scroll: ScrollState): void {
    const els = this.els;
    if (!els) return;
    els.centerScroll.scrollTop = scroll.centerTop;
    els.centerScroll.scrollLeft = scroll.centerLeft;
    if (this.syncScroll) {
      els.leftPane.scrollTop = scroll.centerTop;
      els.leftPane.scrollLeft = scroll.centerLeft;
      els.rightPane.scrollTop = scroll.centerTop;
      els.rightPane.scrollLeft = scroll.centerLeft;
    } else {
      els.leftPane.scrollTop = scroll.leftTop;
      els.leftPane.scrollLeft = scroll.leftLeft;
      els.rightPane.scrollTop = scroll.rightTop;
      els.rightPane.scrollLeft = scroll.rightLeft;
    }
  }

  private ensureUnitVisible(unitIndex: number): void {
    if (!this.doc) return;
    const entries = this.doc.getVisibleEntries(this.collapse, this.expandedRuns, CONTEXT_LINES);
    for (const entry of entries) {
      if (
        entry.kind === 'collapsed' &&
        entry.runKey &&
        entry.runStartUnit !== undefined &&
        entry.runEndUnit !== undefined &&
        unitIndex >= entry.runStartUnit &&
        unitIndex <= entry.runEndUnit
      ) {
        this.expandedRuns.add(entry.runKey);
        return;
      }
    }
  }

  private ensureSelectionVisible(selection: DomSelection | null): void {
    if (!selection) return;
    this.ensureUnitVisible(selection.anchor.unitIndex);
    this.ensureUnitVisible(selection.focus.unitIndex);
  }

  private sideHighlightClass(block: MergeBlock | undefined, side: SideName): string {
    if (!block) return '';
    if (this.isReview) {
      const has = side === 'left' ? block.hasLeft : block.hasRight;
      if (!has) return '';
      const len = (side === 'left' ? block.leftLines : block.rightLines).length;
      if (block.baseLines.length === 0) {
        return len > 0 ? 'hl-added' : '';
      }
      if (len === 0) return '';
      return 'hl-modified';
    }
    if (block.type === 'conflict' || block.type === 'simple') {
      return 'hl-conflict';
    }
    const has = side === 'left' ? block.hasLeft : block.hasRight;
    if (!has) return '';
    const len = (side === 'left' ? block.leftLines : block.rightLines).length;
    if (block.baseLines.length === 0) {
      return len > 0 ? 'hl-added' : '';
    }
    if (len === 0) return '';
    return 'hl-modified';
  }

  private resultHighlightClass(block: MergeBlock): string {
    if (this.isReview) {
      return block.hasLeft && block.hasRight ? 'hl-resolved' : '';
    }
    if (block.manual) {
      return 'hl-manual';
    }
    switch (block.type) {
      case 'conflict':
      case 'simple': {
        if (!isBlockResolved(block)) {
          return 'hl-conflict';
        }
        if (block.simpleMerged) {
          return 'hl-resolved';
        }
        if (block.leftChoice === 'accepted' || block.rightChoice === 'accepted') {
          return 'hl-resolved';
        }
        return 'hl-ignored';
      }
      case 'left': {
        if (block.leftChoice === 'accepted') {
          return block.baseLines.length === 0 ? 'hl-added' : 'hl-modified';
        }
        return block.leftChoice === 'ignored' ? 'hl-ignored' : '';
      }
      case 'right': {
        if (block.rightChoice === 'accepted') {
          return block.baseLines.length === 0 ? 'hl-added' : 'hl-modified';
        }
        return block.rightChoice === 'ignored' ? 'hl-ignored' : '';
      }
      case 'identical': {
        if (block.leftChoice === 'accepted' && block.rightChoice === 'accepted') {
          return block.baseLines.length === 0 ? 'hl-added' : 'hl-modified';
        }
        if (block.leftChoice === 'ignored' && block.rightChoice === 'ignored') {
          return 'hl-ignored';
        }
        return '';
      }
    }
  }

  private resultCellClasses(unit: MergeUnit, block: MergeBlock | undefined): string[] {
    const classes = ['cell', 'result-cell'];
    if (unit.kind === 'equal') {
      const edited =
        unit.resultLines.length !== 1 || unit.resultLines[0] !== unit.leftLines[0];
      if (edited) classes.push('hl-manual');
    } else if (unit.kind === 'manual') {
      classes.push('hl-manual');
    } else if (block) {
      const hl = this.resultHighlightClass(block);
      if (hl) classes.push(hl);
    }
    return classes;
  }

  private controlState(
    block: MergeBlock,
    side: SideName,
    action: 'accept' | 'ignore',
  ): 'active' | 'inactive' {
    if (block.manual) {
      return 'inactive';
    }
    const choice = side === 'left' ? block.leftChoice : block.rightChoice;
    if (action === 'accept') {
      if (choice === 'accepted') return 'active';
      if (block.type === 'simple' && block.simpleMerged) return 'active';
      return 'inactive';
    }
    if (choice === 'ignored') {
      if (
        block.type === 'identical' &&
        (block.leftChoice === 'accepted' || block.rightChoice === 'accepted')
      ) {
        return 'inactive';
      }
      return 'active';
    }
    return 'inactive';
  }

  private applyControlButtonState(
    btn: HTMLButtonElement,
    block: MergeBlock,
    side: SideName,
    action: 'accept' | 'ignore',
  ): void {
    const state = this.controlState(block, side, action);
    btn.classList.toggle('is-active', state === 'active');
    btn.classList.toggle('is-ignore-active', action === 'ignore' && state === 'active');
  }

  private makeControlButton(
    block: MergeBlock,
    side: SideName,
    action: 'accept' | 'ignore',
  ): HTMLButtonElement {
    const btn = h('button', 'g-btn');
    btn.type = 'button';
    btn.dataset.blockId = String(block.id);
    btn.dataset.side = side;
    btn.dataset.action = action;
    const iconName: IconName =
      action === 'accept' ? (side === 'left' ? 'double-right' : 'double-left') : 'x';
    btn.innerHTML = iconSvg(iconName);
    const labelKey: MessageKey =
      action === 'accept'
        ? side === 'left'
          ? 'merge.control.acceptLeft'
          : 'merge.control.acceptRight'
        : side === 'left'
          ? 'merge.control.ignoreLeft'
          : 'merge.control.ignoreRight';
    const isConflict = block.type === 'conflict' || block.type === 'simple';
    const label = this.tr(labelKey);
    btn.title = isConflict ? `${label} — ${this.tr('merge.control.hint')}` : label;
    btn.setAttribute('aria-label', label);
    this.applyControlButtonState(btn, block, side, action);
    return btn;
  }

  private renderAll(
    preserveSelection: DomSelection | null,
    options: { focusEditor?: boolean; scroll?: ScrollState } = {},
  ): void {
    const doc = this.doc;
    const els = this.els;
    if (!doc || !els) {
      return;
    }
    const scroll = options.scroll ?? this.captureScrollState();
    this.ensureSelectionVisible(preserveSelection);
    closePopover();

    const entries = doc.getVisibleEntries(this.collapse, this.expandedRuns, CONTEXT_LINES);
    const allRows = doc.buildRows();
    const rowsByUnit = new Map<number, DisplayRow[]>();
    for (const row of allRows) {
      let list = rowsByUnit.get(row.unitId);
      if (!list) {
        list = [];
        rowsByUnit.set(row.unitId, list);
      }
      list.push(row);
    }

    const leftFrag = document.createDocumentFragment();
    const centerFrag = document.createDocumentFragment();
    const rightFrag = document.createDocumentFragment();
    const gutterLeftFrag = document.createDocumentFragment();
    const gutterRightFrag = document.createDocumentFragment();

    for (const entry of entries) {
      if (entry.kind === 'collapsed') {
        this.appendCollapsedRow(entry, leftFrag, centerFrag, rightFrag, gutterLeftFrag, gutterRightFrag);
        continue;
      }
      const unitIndex = entry.unitIndex!;
      const unit = doc.units[unitIndex];
      if (!unit) continue;
      const block =
        unit.kind === 'block' && unit.blockId !== undefined
          ? doc.getBlock(unit.blockId)
          : undefined;
      const rows = rowsByUnit.get(unit.id) ?? [];
      for (const row of rows) {
        this.appendRow(
          row,
          unit,
          block,
          leftFrag,
          centerFrag,
          rightFrag,
          gutterLeftFrag,
          gutterRightFrag,
        );
      }
    }

    clear(els.leftCode);
    clear(els.centerCode);
    clear(els.rightCode);
    clear(els.gutterLeft);
    clear(els.gutterRight);
    els.leftCode.append(leftFrag);
    els.centerCode.append(centerFrag);
    els.rightCode.append(rightFrag);
    els.gutterLeft.append(gutterLeftFrag);
    els.gutterRight.append(gutterRightFrag);

    this.updateChrome();
    this.updateSyncClasses();
    this.applyScrollState(scroll);
    if (preserveSelection) {
      this.setDomSelection(preserveSelection, Boolean(options.focusEditor));
    }
  }

  private appendCollapsedRow(
    entry: CollapsedEntry,
    leftFrag: DocumentFragment,
    centerFrag: DocumentFragment,
    rightFrag: DocumentFragment,
    gutterLeftFrag: DocumentFragment,
    gutterRightFrag: DocumentFragment,
  ): void {
    const hidden = entry.hiddenCount ?? 0;
    const label = this.tc('merge.collapsed', hidden);
    const key = entry.runKey ?? '';

    leftFrag.append(h('div', 'cell side-cell collapsed-cell'));
    rightFrag.append(h('div', 'cell side-cell collapsed-cell'));

    const centerCell = h('div', 'cell result-cell collapsed-cell');
    centerCell.contentEditable = 'false';
    centerCell.dataset.runKey = key;
    centerCell.title = this.tr('merge.collapsed.expand');
    centerCell.append(icon('collapse'));
    centerCell.append(h('span', 'collapsed-label', label));
    centerCell.append(h('span', 'collapsed-hint', `· ${this.tr('merge.collapsed.expand')}`));
    centerFrag.append(centerCell);

    const gl = h('div', 'g-row g-left g-collapsed-row');
    gl.append(h('span', 'g-controls'), h('span', 'g-num g-dots', '⋯'), h('span', 'g-num'));
    gutterLeftFrag.append(gl);
    const gr = h('div', 'g-row g-right g-collapsed-row');
    gr.append(h('span', 'g-num g-dots', '⋯'), h('span', 'g-controls'));
    gutterRightFrag.append(gr);
  }

  private appendRow(
    row: DisplayRow,
    unit: MergeUnit,
    block: MergeBlock | undefined,
    leftFrag: DocumentFragment,
    centerFrag: DocumentFragment,
    rightFrag: DocumentFragment,
    gutterLeftFrag: DocumentFragment,
    gutterRightFrag: DocumentFragment,
  ): void {
    // Left pane cell
    const leftCell = h('div', 'cell side-cell');
    if (row.leftText === undefined) {
      leftCell.classList.add('gap-cell');
    } else {
      leftCell.textContent = row.leftText;
      const hl = unit.kind === 'block' ? this.sideHighlightClass(block, 'left') : '';
      if (hl) leftCell.classList.add(hl);
    }
    leftCell.dataset.unitIndex = String(row.unitIndex);
    leftFrag.append(leftCell);

    // Right pane cell
    const rightCell = h('div', 'cell side-cell');
    if (row.rightText === undefined) {
      rightCell.classList.add('gap-cell');
    } else {
      rightCell.textContent = row.rightText;
      const hl = unit.kind === 'block' ? this.sideHighlightClass(block, 'right') : '';
      if (hl) rightCell.classList.add(hl);
    }
    rightCell.dataset.unitIndex = String(row.unitIndex);
    rightFrag.append(rightCell);

    // Center result cell
    if (row.resultText === undefined) {
      const gap = h('div', 'cell result-cell gap-cell');
      gap.contentEditable = 'false';
      gap.setAttribute('aria-hidden', 'true');
      centerFrag.append(gap);
    } else {
      const classes = this.resultCellClasses(unit, block);
      const cell = h('div', classes.join(' '));
      cell.contentEditable = this.isReview ? 'false' : 'true';
      cell.dataset.unitIndex = String(row.unitIndex);
      cell.dataset.lineIndex = String(row.rowInUnit);
      cell.dataset.unitId = String(unit.id);
      if (unit.blockId !== undefined) {
        cell.dataset.blockId = String(unit.blockId);
      }
      if (row.resultText === '') {
        cell.append(h('br'));
      } else {
        cell.textContent = row.resultText;
      }
      centerFrag.append(cell);
    }

    // Gutter left: [controls][left line no][result line no]
    const gutterHl =
      row.kind === 'block' && block ? this.resultHighlightClass(block) : '';
    const gl = h('div', `g-row g-left${gutterHl ? ` ${gutterHl}` : ''}`);
    const glControls = h('span', 'g-controls g-controls-left');
    if (!this.isReview && row.kind === 'block' && row.isFirstRowOfUnit && block && block.hasLeft) {
      glControls.append(
        this.makeControlButton(block, 'left', 'ignore'),
        this.makeControlButton(block, 'left', 'accept'),
      );
    }
    gl.append(glControls);
    gl.append(h('span', 'g-num g-num-src', row.leftLineNumber !== undefined ? String(row.leftLineNumber) : ''));
    gl.append(
      h('span', 'g-num g-num-res', row.resultLineNumber !== undefined ? String(row.resultLineNumber) : ''),
    );
    gutterLeftFrag.append(gl);

    // Gutter right: [right line no][controls]
    const gr = h('div', `g-row g-right${gutterHl ? ` ${gutterHl}` : ''}`);
    gr.append(h('span', 'g-num g-num-src', row.rightLineNumber !== undefined ? String(row.rightLineNumber) : ''));
    const grControls = h('span', 'g-controls g-controls-right');
    if (!this.isReview && row.kind === 'block' && row.isFirstRowOfUnit && block && block.hasRight) {
      grControls.append(
        this.makeControlButton(block, 'right', 'accept'),
        this.makeControlButton(block, 'right', 'ignore'),
      );
    }
    gr.append(grControls);
    gutterRightFrag.append(gr);
  }

  private updateChrome(): void {
    const doc = this.doc;
    const els = this.els;
    if (!doc || !els) return;
    const blocks = doc.blocks;
    if (this.isReview) {
      els.summary.textContent = this.tr('merge.review.readOnly');
      els.prevBtn.disabled = blocks.length === 0;
      els.nextBtn.disabled = blocks.length === 0;
      els.collapseBtn.classList.toggle('toggle-active', this.collapse);
      return;
    }
    const s = doc.summarize();
    const remaining = Math.max(0, s.conflicts - s.resolvedConflicts);
    const changesText = this.tc('merge.summary.changes', s.changes);
    const conflictsText = this.tc('merge.summary.conflicts', remaining);
    els.summary.textContent = this.tr('merge.summary.join', {
      changes: changesText,
      conflicts: conflictsText,
    });

    const hasLeftApply = blocks.some(
      (b) => b.type === 'left' && !b.manual && b.leftChoice !== 'accepted',
    );
    const hasRightApply = blocks.some(
      (b) => b.type === 'right' && !b.manual && b.rightChoice !== 'accepted',
    );
    const hasIdenticalApply = blocks.some(
      (b) =>
        b.type === 'identical' &&
        !b.manual &&
        !(b.leftChoice === 'accepted' && b.rightChoice === 'accepted'),
    );
    if (els.applyLeftBtn) els.applyLeftBtn.disabled = !hasLeftApply;
    if (els.applyRightBtn) els.applyRightBtn.disabled = !hasRightApply;
    if (els.applyAllBtn) {
      els.applyAllBtn.disabled = !(hasLeftApply || hasRightApply || hasIdenticalApply);
    }

    const simpleAvailable = blocks.some((b) => b.type === 'simple' && !isBlockResolved(b));
    if (els.resolveSimpleBtn) {
      els.resolveSimpleBtn.disabled = !simpleAvailable;
      els.resolveSimpleBtn.title = this.tr(
        simpleAvailable ? 'merge.tip.resolveSimple' : 'merge.tip.resolveSimpleNone',
      );
      els.resolveSimpleBtn.classList.toggle('magic-available', simpleAvailable);
    }

    els.prevBtn.disabled = blocks.length === 0;
    els.nextBtn.disabled = blocks.length === 0;
    els.collapseBtn.classList.toggle('toggle-active', this.collapse);

    const hasUnresolved = doc.hasUnresolvedConflicts();
    if (els.acceptLeftBtn) els.acceptLeftBtn.disabled = !hasUnresolved;
    if (els.acceptRightBtn) els.acceptRightBtn.disabled = !hasUnresolved;
  }

  private updateGutterControlButtons(): void {
    const doc = this.doc;
    const els = this.els;
    if (!doc || !els) return;
    for (const container of [els.gutterLeft, els.gutterRight]) {
      container.querySelectorAll<HTMLButtonElement>('button.g-btn').forEach((btn) => {
        const blockId = Number(btn.dataset.blockId);
        const side = btn.dataset.side as SideName;
        const action = btn.dataset.action as 'accept' | 'ignore';
        const block = doc.getBlock(blockId);
        if (block) {
          this.applyControlButtonState(btn, block, side, action);
        }
      });
    }
  }

  private updateUnitClasses(unitIndex: number): void {
    const doc = this.doc;
    const els = this.els;
    if (!doc || !els) return;
    const unit = doc.units[unitIndex];
    if (!unit) return;
    const block =
      unit.kind === 'block' && unit.blockId !== undefined
        ? doc.getBlock(unit.blockId)
        : undefined;
    els.centerCode
      .querySelectorAll<HTMLElement>(`.result-cell[data-unit-index="${unitIndex}"]`)
      .forEach((cell) => {
        if (cell.dataset.lineIndex === undefined) {
          return;
        }
        cell.className = this.resultCellClasses(unit, block).join(' ');
      });
  }

  // -------------------------------------------------------------------------
  // DOM selection
  // -------------------------------------------------------------------------

  private cellForNode(node: Node | null): HTMLElement | null {
    if (!node || !this.els) return null;
    let element: Element | null = null;
    if (node.nodeType === Node.TEXT_NODE) {
      element = node.parentElement;
    } else if (node instanceof Element) {
      element = node;
    }
    if (!element) return null;
    const cell = element.closest<HTMLElement>('.result-cell[data-unit-index]');
    if (!cell || !this.els.centerCode.contains(cell)) {
      return null;
    }
    return cell;
  }

  private boundaryToPos(node: Node, offset: number, fallback: 'start' | 'end'): LinePos | null {
    if (!this.doc || !this.els) return null;
    const doc = this.doc;
    let cell = this.cellForNode(node);
    if (!cell && node === this.els.centerCode) {
      const cells = Array.from(
        this.els.centerCode.querySelectorAll<HTMLElement>('.result-cell[data-unit-index]'),
      );
      if (cells.length === 0) return null;
      const target = fallback === 'start' ? cells[0] : cells[cells.length - 1];
      const unitIndex = Number(target.dataset.unitIndex);
      const lineIndex = Number(target.dataset.lineIndex);
      const line = doc.units[unitIndex]?.resultLines[lineIndex] ?? '';
      return { unitIndex, lineIndex, col: fallback === 'start' ? 0 : line.length };
    }
    if (!cell) return null;
    const unitIndex = Number(cell.dataset.unitIndex);
    const lineIndex = Number(cell.dataset.lineIndex);
    if (!Number.isFinite(unitIndex) || !Number.isFinite(lineIndex)) return null;
    const unit = doc.units[unitIndex];
    if (!unit) return null;
    const line = unit.resultLines[lineIndex];
    if (line === undefined) return null;
    let col = 0;
    if (node.nodeType === Node.TEXT_NODE && cell.contains(node)) {
      col = offset;
    } else if (node === cell && offset === 0) {
      col = 0;
    } else {
      const range = document.createRange();
      range.selectNodeContents(cell);
      try {
        range.setEnd(node, offset);
      } catch {
        // keep whole-cell length
      }
      col = range.toString().length;
    }
    col = Math.max(0, Math.min(col, line.length));
    return { unitIndex, lineIndex, col };
  }

  private captureSelection(): DomSelection | null {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || !selection.anchorNode || !selection.focusNode) {
      return null;
    }
    const anchor = this.boundaryToPos(selection.anchorNode, selection.anchorOffset, 'start');
    const focus = this.boundaryToPos(selection.focusNode, selection.focusOffset, 'end');
    if (!anchor || !focus) {
      return null;
    }
    return { anchor, focus };
  }

  private currentEditRange(): EditRange | null {
    if (!this.doc) return null;
    const selection = this.captureSelection();
    if (!selection) {
      const first = this.doc.firstPos();
      if (!first) return null;
      return { start: first, end: first, collapsed: true };
    }
    let { anchor, focus } = selection;
    if (comparePos(anchor, focus) > 0) {
      [anchor, focus] = [focus, anchor];
    }
    return { start: anchor, end: focus, collapsed: samePos(anchor, focus) };
  }

  private domPointFor(pos: LinePos): { node: Node; offset: number } | null {
    if (!this.els) return null;
    const cell = this.els.centerCode.querySelector<HTMLElement>(
      `.result-cell[data-unit-index="${pos.unitIndex}"][data-line-index="${pos.lineIndex}"]`,
    );
    if (!cell) return null;
    const first = cell.firstChild;
    if (first && first.nodeType === Node.TEXT_NODE) {
      const length = (first.textContent ?? '').length;
      return { node: first, offset: Math.max(0, Math.min(pos.col, length)) };
    }
    return { node: cell, offset: 0 };
  }

  private setDomSelection(selection: DomSelection | null, focusEditor: boolean): void {
    if (!this.doc || !this.els || !selection) {
      if (focusEditor) {
        this.els?.centerCode.focus({ preventScroll: true });
      }
      return;
    }
    let { anchor, focus } = selection;
    if (comparePos(anchor, focus) > 0) {
      [anchor, focus] = [focus, anchor];
    }
    const anchorPoint = this.domPointFor(anchor);
    const focusPoint = this.domPointFor(focus);
    if (!anchorPoint) {
      if (focusEditor) this.els.centerCode.focus({ preventScroll: true });
      return;
    }
    const domSelection = window.getSelection();
    if (!domSelection) return;
    if (focusEditor) {
      this.els.centerCode.focus({ preventScroll: true });
    }
    const range = document.createRange();
    range.setStart(anchorPoint.node, anchorPoint.offset);
    range.collapse(true);
    domSelection.removeAllRanges();
    domSelection.addRange(range);
    if (focusPoint && !samePos(anchor, focus)) {
      try {
        domSelection.extend(focusPoint.node, focusPoint.offset);
      } catch {
        // ignore
      }
    }
    if (focusEditor) {
      const cell = this.cellForNode(anchorPoint.node);
      if (cell) this.ensureCellVisible(cell);
    }
  }

  private ensureCellVisible(cell: HTMLElement): void {
    const els = this.els;
    if (!els) return;
    const containerRect = els.centerScroll.getBoundingClientRect();
    const cellRect = cell.getBoundingClientRect();
    const pad = 8;
    if (cellRect.top < containerRect.top + pad) {
      els.centerScroll.scrollTop -= containerRect.top + pad - cellRect.top;
    } else if (cellRect.bottom > containerRect.bottom - pad) {
      els.centerScroll.scrollTop += cellRect.bottom - (containerRect.bottom - pad);
    }
  }

  // -------------------------------------------------------------------------
  // Editor events
  // -------------------------------------------------------------------------

  private syncActiveCellFromDom(): { unitIndex: number; lineIndex: number; changed: boolean } | null {
    if (!this.doc || this.isReview) return null;
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return null;
    const cell = this.cellForNode(selection.anchorNode);
    if (!cell || cell.dataset.lineIndex === undefined) return null;
    const unitIndex = Number(cell.dataset.unitIndex);
    const lineIndex = Number(cell.dataset.lineIndex);
    if (!Number.isFinite(unitIndex) || !Number.isFinite(lineIndex)) return null;
    const unit = this.doc.units[unitIndex];
    if (!unit) return null;
    const before = unit.resultLines[lineIndex];
    if (before === undefined) return null;
    const text = cell.textContent ?? '';
    if (text === before) {
      return { unitIndex, lineIndex, changed: false };
    }
    this.doc.setLineText(unitIndex, lineIndex, text);
    return { unitIndex, lineIndex, changed: true };
  }

  private onBeforeInput(event: InputEvent): void {
    if (!this.doc || this.composing || this.isReview) return;
    const type = event.inputType;
    // Native typing over a selection that spans several result rows cannot be
    // synchronised cell by cell, so handle it through the merge document.
    if (type === 'insertText' || type === 'insertReplacementText') {
      this.syncActiveCellFromDom();
      const selection = this.captureSelection();
      if (selection) {
        let { anchor, focus } = selection;
        if (comparePos(anchor, focus) > 0) {
          [anchor, focus] = [focus, anchor];
        }
        if (!samePos(anchor, focus)) {
          const cellA = this.cellAt(anchor);
          const cellB = this.cellAt(focus);
          if (cellA !== cellB) {
            event.preventDefault();
            const text = event.data ?? '';
            this.pushUndo(false);
            const caret = this.doc.replaceRange(anchor, focus, text);
            this.renderAll({ anchor: caret, focus: caret }, { focusEditor: true });
            return;
          }
        }
      }
    }
    if (
      type.startsWith('insert') ||
      type === 'deleteContentBackward' ||
      type === 'deleteContentForward'
    ) {
      this.pushUndo(true);
    }
  }

  private cellAt(pos: LinePos): HTMLElement | null {
    if (!this.els) return null;
    return this.els.centerCode.querySelector<HTMLElement>(
      `.result-cell[data-unit-index="${pos.unitIndex}"][data-line-index="${pos.lineIndex}"]`,
    );
  }

  private onEditorInput(): void {
    if (this.isReview) return;
    const res = this.syncActiveCellFromDom();
    if (!res || !res.changed) {
      return;
    }
    this.updateUnitClasses(res.unitIndex);
    this.updateChrome();
    this.updateGutterControlButtons();
  }

  private applyEdit(
    edit: (range: EditRange) => LinePos | null,
    options: { coalesce?: boolean } = {},
  ): void {
    if (!this.doc) return;
    this.syncActiveCellFromDom();
    const range = this.currentEditRange();
    if (!range) return;
    this.pushUndo(Boolean(options.coalesce));
    const caret = edit(range);
    if (caret) {
      this.renderAll({ anchor: caret, focus: caret }, { focusEditor: true });
    } else {
      this.renderAll(null);
    }
  }

  private onEditorKeyDown(event: KeyboardEvent): void {
    if (this.isReview || !this.doc || event.isComposing || event.keyCode === 229) {
      return;
    }
    const mod = event.metaKey || event.ctrlKey;
    const key = event.key;
    const lower = key.toLowerCase();
    if (mod && !event.altKey && lower === 'z') {
      event.preventDefault();
      if (event.shiftKey) this.redo();
      else this.undo();
      return;
    }
    if (mod && !event.altKey && lower === 'y') {
      event.preventDefault();
      this.redo();
      return;
    }
    if (mod && !event.altKey && lower === 'a') {
      event.preventDefault();
      this.selectAllResult();
      return;
    }
    const acceptChord = (event.metaKey && event.ctrlKey) || (event.ctrlKey && event.altKey);
    if (acceptChord && (key === 'ArrowRight' || key === 'ArrowLeft')) {
      event.preventDefault();
      this.resolveAtCaret(key === 'ArrowRight' ? 'left' : 'right');
      return;
    }
    if (key === 'Enter' && !mod && !event.altKey) {
      event.preventDefault();
      this.applyEdit(({ start, end }) => {
        const line = this.doc!.units[start.unitIndex]?.resultLines[start.lineIndex] ?? '';
        const indent = /^[ \t]*/.exec(line)?.[0] ?? '';
        return this.doc!.replaceRange(start, end, `\n${indent}`);
      });
      return;
    }
    if (key === 'Tab') {
      event.preventDefault();
      if (event.shiftKey) {
        this.outdentSelection();
      } else {
        const tabSize = this.init?.options.tabSize ?? 4;
        this.applyEdit(({ start, end }) => {
          const spaces = tabSize - (start.col % tabSize);
          return this.doc!.replaceRange(start, end, ' '.repeat(spaces));
        });
      }
      return;
    }
    if (key === 'Backspace' && !mod && !event.altKey) {
      event.preventDefault();
      this.applyEdit(
        ({ start, end, collapsed }) => {
          if (!collapsed) {
            return this.doc!.deleteRange(start, end);
          }
          return this.doc!.backspace(start);
        },
        { coalesce: true },
      );
      return;
    }
    if (key === 'Delete' && !mod && !event.altKey) {
      event.preventDefault();
      this.applyEdit(
        ({ start, end, collapsed }) => {
          if (!collapsed) {
            return this.doc!.deleteRange(start, end);
          }
          return this.doc!.deleteForward(start);
        },
        { coalesce: true },
      );
    }
  }

  private outdentSelection(): void {
    const doc = this.doc;
    if (!doc) return;
    this.syncActiveCellFromDom();
    const range = this.currentEditRange();
    if (!range) return;
    this.pushUndo(false);
    const flat: Array<{ u: number; l: number }> = [];
    for (let u = 0; u < doc.units.length; u += 1) {
      for (let l = 0; l < doc.units[u].resultLines.length; l += 1) {
        flat.push({ u, l });
      }
    }
    const si = flat.findIndex(
      (r) => r.u === range.start.unitIndex && r.l === range.start.lineIndex,
    );
    let ei = flat.findIndex((r) => r.u === range.end.unitIndex && r.l === range.end.lineIndex);
    if (si < 0 || ei < 0) return;
    if (ei > si && range.end.col === 0) {
      ei -= 1;
    }
    const tabSize = this.init?.options.tabSize ?? 4;
    for (let i = si; i <= ei; i += 1) {
      const { u, l } = flat[i];
      const line = doc.units[u].resultLines[l];
      let remove = 0;
      if (line.startsWith('\t')) {
        remove = 1;
      } else {
        let count = 0;
        while (count < tabSize && line[count] === ' ') count += 1;
        remove = count;
      }
      if (remove > 0) {
        doc.replaceRange({ unitIndex: u, lineIndex: l, col: 0 }, { unitIndex: u, lineIndex: l, col: remove }, '');
      }
    }
    this.renderAll(null);
  }

  private onCopy(event: ClipboardEvent, cut: boolean): void {
    const doc = this.doc;
    if (!doc) return;
    const range = this.currentEditRange();
    if (!range || range.collapsed) {
      if (cut) event.preventDefault();
      return;
    }
    const text = doc.getTextInRange(range.start, range.end);
    if (event.clipboardData) {
      event.clipboardData.setData('text/plain', text);
    }
    event.preventDefault();
    if (cut) {
      this.applyEdit(({ start, end }) => doc.deleteRange(start, end));
    }
  }

  private onPaste(event: ClipboardEvent): void {
    const doc = this.doc;
    if (!doc) return;
    if (this.isReview) {
      event.preventDefault();
      return;
    }
    event.preventDefault();
    const raw = event.clipboardData?.getData('text/plain') ?? '';
    const text = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    this.applyEdit(({ start, end }) => doc.replaceRange(start, end, text));
  }

  private selectAllResult(): void {
    const doc = this.doc;
    const els = this.els;
    if (!doc || !els) return;
    const first = doc.firstPos();
    const last = doc.lastPos();
    if (!first || !last) return;
    els.centerCode.focus({ preventScroll: true });
    this.setDomSelection({ anchor: first, focus: last }, false);
  }

  // -------------------------------------------------------------------------
  // Undo / redo
  // -------------------------------------------------------------------------

  private snapshot(): UndoSnapshot | null {
    if (!this.doc) return null;
    return { saved: this.doc.serialize(), selection: this.captureSelection() };
  }

  private pushUndo(coalesce: boolean): void {
    if (!this.doc) return;
    const now = Date.now();
    if (coalesce && now - this.lastTypingAt < 700 && this.undoStack.length > 0) {
      this.lastTypingAt = now;
      return;
    }
    const snap = this.snapshot();
    if (!snap) return;
    this.undoStack.push(snap);
    if (this.undoStack.length > 200) {
      this.undoStack.shift();
    }
    this.redoStack = [];
    this.lastTypingAt = coalesce ? now : 0;
  }

  private restoreSnapshot(snap: UndoSnapshot): void {
    if (!this.doc) return;
    if (!this.doc.restore(snap.saved)) {
      return;
    }
    this.renderAll(snap.selection, { focusEditor: true });
  }

  private undo(): void {
    if (!this.doc) return;
    this.syncActiveCellFromDom();
    if (this.undoStack.length === 0) return;
    const current = this.snapshot();
    if (current) this.redoStack.push(current);
    const snap = this.undoStack.pop()!;
    this.lastTypingAt = 0;
    this.restoreSnapshot(snap);
  }

  private redo(): void {
    if (!this.doc) return;
    this.syncActiveCellFromDom();
    if (this.redoStack.length === 0) return;
    const current = this.snapshot();
    if (current) this.undoStack.push(current);
    const snap = this.redoStack.pop()!;
    this.lastTypingAt = 0;
    this.restoreSnapshot(snap);
  }

  // -------------------------------------------------------------------------
  // Block actions
  // -------------------------------------------------------------------------

  private onControlClick(blockId: number, side: SideName, action: 'accept' | 'ignore'): void {
    const doc = this.doc;
    if (!doc) return;
    this.syncActiveCellFromDom();
    const block = doc.getBlock(blockId);
    if (!block) return;
    this.pushUndo(false);
    const toggles = block.type === 'left' || block.type === 'right' || block.type === 'identical';
    if (action === 'accept') {
      const accepted =
        block.type === 'identical'
          ? block.leftChoice === 'accepted' && block.rightChoice === 'accepted'
          : (side === 'left' ? block.leftChoice : block.rightChoice) === 'accepted';
      if (accepted && !block.manual && toggles) {
        doc.reset(blockId);
      } else {
        doc.accept(blockId, side);
      }
    } else {
      const ignored =
        block.type === 'identical'
          ? block.leftChoice === 'ignored' && block.rightChoice === 'ignored'
          : (side === 'left' ? block.leftChoice : block.rightChoice) === 'ignored';
      if (ignored && !block.manual && toggles) {
        doc.reset(blockId);
      } else {
        doc.ignore(blockId, side);
      }
    }
    this.renderAll(null);
  }

  private applyNonConflicting(scope: 'left' | 'right' | 'all'): void {
    const doc = this.doc;
    if (!doc) return;
    this.syncActiveCellFromDom();
    this.pushUndo(false);
    doc.applyNonConflicting(scope);
    this.renderAll(null);
  }

  private resolveAllSimple(): void {
    const doc = this.doc;
    if (!doc) return;
    this.syncActiveCellFromDom();
    this.pushUndo(false);
    doc.resolveAllSimpleBlocks();
    this.renderAll(null);
  }

  private acceptAllConflicts(side: SideName): void {
    const doc = this.doc;
    if (!doc) return;
    this.syncActiveCellFromDom();
    this.pushUndo(false);
    doc.acceptAll(side);
    this.renderAll(null);
  }

  /** JetBrains-style shortcut: accept the left/right side of the block at the caret. */
  private resolveAtCaret(side: SideName): void {
    const doc = this.doc;
    if (!doc) return;
    this.syncActiveCellFromDom();
    const selection = this.captureSelection();
    const pos = selection
      ? comparePos(selection.anchor, selection.focus) <= 0
        ? selection.anchor
        : selection.focus
      : doc.firstPos();
    if (!pos) return;
    const unit = doc.units[pos.unitIndex];
    if (!unit || unit.kind !== 'block' || unit.blockId === undefined) return;
    const block = doc.getBlock(unit.blockId);
    if (!block) return;
    if (side === 'left' ? !block.hasLeft : !block.hasRight) return;
    this.pushUndo(false);
    doc.accept(block.id, side);
    this.renderAll(null);
  }

  private resetBlockWithUndo(blockId: number): void {
    const doc = this.doc;
    if (!doc) return;
    this.pushUndo(false);
    doc.reset(blockId);
    this.renderAll(null);
  }

  private toggleCollapse(): void {
    this.collapse = !this.collapse;
    this.renderAll(null);
  }

  private toggleSync(): void {
    this.syncScroll = !this.syncScroll;
    this.updateSyncClasses();
    const els = this.els;
    if (els && this.syncScroll) {
      els.leftPane.scrollTop = els.centerScroll.scrollTop;
      els.leftPane.scrollLeft = els.centerScroll.scrollLeft;
      els.rightPane.scrollTop = els.centerScroll.scrollTop;
      els.rightPane.scrollLeft = els.centerScroll.scrollLeft;
    }
  }

  // -------------------------------------------------------------------------
  // Navigation
  // -------------------------------------------------------------------------

  private navigateBlock(direction: 1 | -1): void {
    const doc = this.doc;
    if (!doc || doc.blocks.length === 0) return;
    const count = doc.blocks.length;
    let next: number;
    if (this.activeBlockId === null) {
      next = direction > 0 ? 0 : count - 1;
    } else {
      next = (this.activeBlockId + direction + count) % count;
    }
    this.activeBlockId = next;
    this.focusBlock(next);
  }

  private focusBlock(blockId: number, flash = true): void {
    const doc = this.doc;
    const els = this.els;
    if (!doc || !els) return;
    const unitIndex = doc.units.findIndex((u) => u.kind === 'block' && u.blockId === blockId);
    if (unitIndex < 0) return;
    const cell = els.centerCode.querySelector<HTMLElement>(
      `.result-cell[data-unit-index="${unitIndex}"]:not(.collapsed-cell)`,
    );
    const sideCell = els.leftCode.querySelector<HTMLElement>(`[data-unit-index="${unitIndex}"]`);
    const target = cell ?? sideCell;
    if (target) {
      target.scrollIntoView({ block: 'center', inline: 'nearest' });
    }
    if (flash) {
      const mark = (root: HTMLElement | null) => {
        if (!root) return;
        root
          .querySelectorAll<HTMLElement>(`[data-unit-index="${unitIndex}"]`)
          .forEach((el) => {
            el.classList.add('nav-flash');
            window.setTimeout(() => el.classList.remove('nav-flash'), 1000);
          });
      };
      mark(els.centerCode);
      mark(els.leftCode);
      mark(els.rightCode);
    }
  }

  private focusFirstUnresolved(): void {
    const doc = this.doc;
    if (!doc) return;
    const block = doc.blocks.find(
      (b) => (b.type === 'conflict' || b.type === 'simple') && !isBlockResolved(b),
    );
    if (block) {
      this.activeBlockId = block.id;
      this.focusBlock(block.id);
    }
  }

  // -------------------------------------------------------------------------
  // Apply / save
  // -------------------------------------------------------------------------

  private applyChanges(): void {
    const doc = this.doc;
    if (!doc) return;
    this.syncActiveCellFromDom();
    const summary = doc.summarize();
    const remaining = summary.conflicts - summary.resolvedConflicts;
    if (remaining > 0) {
      showToast('warning', this.tc('merge.toast.unresolved', remaining));
      this.focusFirstUnresolved();
      return;
    }
    postToHost({
      type: 'apply',
      resultLines: doc.getResultLines(),
      savedState: doc.serialize(),
    });
  }

  private saveAndClose(): void {
    const doc = this.doc;
    if (!doc) return;
    this.syncActiveCellFromDom();
    postToHost({
      type: 'save',
      resultLines: doc.getResultLines(),
      savedState: doc.serialize(),
    });
  }

  // -------------------------------------------------------------------------
  // Popovers: details, settings, context menu, blame
  // -------------------------------------------------------------------------

  private openDetails(side: SideName, anchor: HTMLElement): void {
    if (!this.init) return;
    const info = side === 'left' ? this.init.leftInfo : this.init.rightInfo;
    const content = this.buildDetailsCard(side, info);
    openPopover({
      anchor,
      align: side === 'left' ? 'left' : 'right',
      content,
      className: 'details-popover',
      minWidth: 340,
    });
  }

  private buildDetailsCard(side: SideName, info: RevisionInfo): HTMLElement {
    const card = h('div', 'details-card');
    const head = h('div', 'details-head');
    const title = this.tr(side === 'left' ? 'merge.details.left' : 'merge.details.right');
    head.append(h('strong', 'details-title', `${title} — ${info.label}`));
    const closeBtn = iconButton('x', this.tr('merge.details.close'), () => closePopover());
    closeBtn.classList.add('details-close');
    head.append(closeBtn);
    card.append(head);
    if (!info.ref && !info.commit && !info.subject) {
      card.append(h('div', 'details-empty', this.tr('merge.details.unavailable')));
      return card;
    }
    const grid = h('div', 'details-grid');
    const addRow = (labelKey: MessageKey, value: string | undefined) => {
      if (!value) return;
      grid.append(h('span', 'details-label', this.tr(labelKey)));
      grid.append(h('span', 'details-value', value));
    };
    addRow('merge.details.revision', info.ref);
    addRow('merge.details.commit', info.commit);
    addRow('merge.details.author', info.author);
    addRow('merge.details.date', formatDate(info.date, this.locale));
    addRow('merge.details.subject', info.subject);
    card.append(grid);
    return card;
  }

  private openSettingsMenu(anchor: HTMLElement): void {
    const entries: MenuEntry[] = [
      {
        label: this.tr('merge.menu.collapse'),
        checked: this.collapse,
        onClick: () => this.toggleCollapse(),
      },
      {
        label: this.tr('merge.menu.syncScrolling'),
        checked: this.syncScroll,
        onClick: () => this.toggleSync(),
      },
    ];
    openPopover({ anchor, align: 'left', content: buildMenu(entries), className: 'settings-menu', minWidth: 230 });
  }

  private mutateBlock(fn: () => void): void {
    if (!this.doc) return;
    this.syncActiveCellFromDom();
    this.pushUndo(false);
    fn();
    this.renderAll(null);
  }

  private onContextMenu(event: MouseEvent): void {
    const doc = this.doc;
    if (!doc || this.isReview) return;
    const target = (event.target as HTMLElement | null)?.closest<HTMLElement>('.result-cell');
    if (!target || target.classList.contains('collapsed-cell')) {
      return;
    }
    const unitIndex = Number(target.dataset.unitIndex);
    if (!Number.isFinite(unitIndex)) return;
    const unit = doc.units[unitIndex];
    if (!unit) return;
    event.preventDefault();
    const block =
      unit.kind === 'block' && unit.blockId !== undefined
        ? doc.getBlock(unit.blockId)
        : undefined;
    const entries: MenuEntry[] = [];
    if (block) {
      const blockId = block.id;
      const isMac = /Mac|iPhone|iPad/i.test(navigator.platform ?? '');
      const initial =
        !block.manual &&
        !block.simpleMerged &&
        block.leftChoice === (block.hasLeft ? 'pending' : 'ignored') &&
        block.rightChoice === (block.hasRight ? 'pending' : 'ignored');
      if (block.hasLeft) {
        entries.push({
          label: this.tr('merge.menu.acceptLeft'),
          icon: 'double-right',
          shortcut: isMac ? '⌃⌘→' : 'Ctrl+Alt+→',
          onClick: () => this.mutateBlock(() => doc.accept(blockId, 'left')),
        });
      }
      if (block.hasRight) {
        entries.push({
          label: this.tr('merge.menu.acceptRight'),
          icon: 'double-left',
          shortcut: isMac ? '⌃⌘←' : 'Ctrl+Alt+←',
          onClick: () => this.mutateBlock(() => doc.accept(blockId, 'right')),
        });
      }
      if (block.hasLeft) {
        entries.push({
          label: this.tr('merge.menu.resolveUsingLeft'),
          onClick: () => this.mutateBlock(() => doc.accept(blockId, 'left')),
        });
      }
      if (block.hasRight) {
        entries.push({
          label: this.tr('merge.menu.resolveUsingRight'),
          onClick: () => this.mutateBlock(() => doc.accept(blockId, 'right')),
        });
      }
      entries.push(
        {
          label: this.tr('merge.menu.ignore'),
          icon: 'x',
          onClick: () => this.mutateBlock(() => doc.ignoreWholeBlock(blockId)),
        },
        {
          label: this.tr('merge.menu.revert'),
          icon: 'revert',
          disabled: initial,
          onClick: () => this.resetBlockWithUndo(blockId),
        },
        'separator',
      );
    }
    entries.push({
      label: this.tr('merge.menu.compareClipboard'),
      icon: 'compare',
      onClick: () => {
        this.syncActiveCellFromDom();
        postToHost({ type: 'compareClipboard', resultLines: this.doc!.getResultLines() });
      },
    });
    const blameTarget = this.blameTargetFor(unitIndex, target.dataset.lineIndex);
    entries.push({
      label: this.tr('merge.menu.annotateBlame'),
      icon: 'blame',
      disabled: !blameTarget,
      onClick: () => {
        if (blameTarget) {
          this.requestBlame(event.clientX, event.clientY, blameTarget.line, blameTarget.side);
        }
      },
    });
    entries.push(
      'separator',
      {
        label: this.tr('merge.menu.collapse'),
        checked: this.collapse,
        onClick: () => this.toggleCollapse(),
      },
      {
        label: this.tr('merge.menu.syncScrolling'),
        checked: this.syncScroll,
        onClick: () => this.toggleSync(),
      },
    );
    openPopover({ point: { x: event.clientX, y: event.clientY }, content: buildMenu(entries), className: 'context-menu' });
  }

  private blameTargetFor(
    unitIndex: number,
    lineIndexText: string | undefined,
  ): { line: number; side: SideName } | null {
    const doc = this.doc;
    if (!doc) return null;
    const lineIndex = lineIndexText !== undefined ? Number(lineIndexText) : NaN;
    const rows = doc.buildRows().filter((r) => r.unitIndex === unitIndex);
    if (rows.length === 0) return null;
    const preferred = rows.find((r) => r.rowInUnit === lineIndex) ?? rows[0];
    if (preferred.leftLineNumber !== undefined) {
      return { line: preferred.leftLineNumber, side: 'left' };
    }
    if (preferred.rightLineNumber !== undefined) {
      return { line: preferred.rightLineNumber, side: 'right' };
    }
    return null;
  }

  private requestBlame(x: number, y: number, line: number, side: SideName): void {
    const requestId = ++this.blameSeq;
    this.pendingBlame = { requestId, x, y };
    openPopover({
      point: { x, y },
      content: this.buildBlameCard(line, null, this.tr('merge.blame.loading')),
      className: 'details-popover blame-popover',
      minWidth: 300,
    });
    postToHost({ type: 'blame', requestId, line, side });
  }

  private handleBlameResult(requestId: number, info: BlameInfo | undefined, error: string | undefined): void {
    const pending = this.pendingBlame;
    if (!pending || pending.requestId !== requestId) {
      return;
    }
    this.pendingBlame = null;
    const line = info?.line ?? 0;
    const message = info ? null : error ?? this.tr('merge.blame.none');
    openPopover({
      point: { x: pending.x, y: pending.y },
      content: this.buildBlameCard(line, info ?? null, message),
      className: 'details-popover blame-popover',
      minWidth: 300,
    });
  }

  private buildBlameCard(line: number, info: BlameInfo | null, message: string | null): HTMLElement {
    const card = h('div', 'details-card blame-card');
    const head = h('div', 'details-head');
    head.append(h('strong', 'details-title', this.tr('merge.blame.title')));
    if (line > 0) {
      head.append(h('span', 'blame-line', this.tr('merge.blame.line', { line })));
    }
    const closeBtn = iconButton('x', this.tr('merge.details.close'), () => closePopover());
    closeBtn.classList.add('details-close');
    head.append(closeBtn);
    card.append(head);
    if (!info) {
      card.append(h('div', 'details-empty', message ?? ''));
      return card;
    }
    const grid = h('div', 'details-grid');
    const addRow = (labelKey: MessageKey, value: string | undefined) => {
      if (!value) return;
      grid.append(h('span', 'details-label', this.tr(labelKey)));
      grid.append(h('span', 'details-value', value));
    };
    addRow('merge.details.commit', info.commit);
    addRow('merge.details.author', info.author);
    addRow('merge.details.date', formatDate(info.date, this.locale));
    addRow('merge.details.subject', info.subject);
    card.append(grid);
    return card;
  }

  // -------------------------------------------------------------------------
  // Global shortcuts
  // -------------------------------------------------------------------------

  private onGlobalKeyDown(event: KeyboardEvent): void {
    if (!this.init || this.init.binary || !this.doc) {
      return;
    }
    if (event.key === 'F7' && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      this.navigateBlock(event.shiftKey ? -1 : 1);
    }
  }
}

const app = new MergeApp();
app.start();

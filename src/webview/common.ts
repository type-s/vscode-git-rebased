import { iconEl, iconSvg, type IconName } from './icons';
import type { Notice } from '../shared/protocol';

export interface VsCodeApi {
  postMessage(message: unknown): void;
  getState<T = unknown>(): T | undefined;
  setState<T>(state: T): void;
}

declare global {
  interface Window {
    acquireVsCodeApi?: () => VsCodeApi;
  }
}

let cachedApi: VsCodeApi | null = null;

export function vscodeApi(): VsCodeApi {
  if (!cachedApi) {
    if (typeof window.acquireVsCodeApi === 'function') {
      cachedApi = window.acquireVsCodeApi();
    } else {
      cachedApi = {
        postMessage: (message: unknown) => {
          window.dispatchEvent(new CustomEvent('harness-post', { detail: message }));
        },
        getState: () => undefined,
        setState: () => undefined,
      };
    }
  }
  return cachedApi;
}

export function postToHost(message: unknown): void {
  vscodeApi().postMessage(message);
}

export function onHostMessage<T>(handler: (message: T) => void): void {
  window.addEventListener('message', (event: MessageEvent) => {
    const data = event.data as T | undefined;
    if (data && typeof data === 'object' && 'type' in (data as Record<string, unknown>)) {
      handler(data as T);
    }
  });
}

// ---------------------------------------------------------------------------
// DOM helpers
// ---------------------------------------------------------------------------

export type Child = Node | string | number | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) {
    node.className = className;
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) {
      continue;
    }
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

export function clear(node: Element): void {
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
}

export function icon(name: IconName, className = ''): HTMLSpanElement {
  return iconEl(name, className);
}

export function setAttrs(
  node: Element,
  attrs: Record<string, string | number | boolean | undefined | null>,
): void {
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) {
      continue;
    }
    if (value === true) {
      node.setAttribute(key, '');
    } else {
      node.setAttribute(key, String(value));
    }
  }
}

export function button(
  className: string,
  label: Child,
  options: {
    title?: string;
    icon?: IconName;
    iconAfter?: IconName;
    onClick?: (event: MouseEvent) => void;
    disabled?: boolean;
    id?: string;
  } = {},
): HTMLButtonElement {
  const node = h('button', `btn ${className}`);
  node.type = 'button';
  if (options.id) {
    node.id = options.id;
  }
  if (options.title) {
    node.title = options.title;
  }
  if (options.icon) {
    node.append(icon(options.icon));
  }
  if (label !== null && label !== undefined && label !== false) {
    node.append(h('span', 'btn-label', label));
  }
  if (options.iconAfter) {
    node.append(icon(options.iconAfter));
  }
  if (options.disabled) {
    node.disabled = true;
  }
  if (options.onClick) {
    node.addEventListener('click', (event) => {
      event.stopPropagation();
      options.onClick?.(event);
    });
  }
  return node;
}

export function iconButton(
  name: IconName,
  title: string,
  onClick: (event: MouseEvent) => void,
  className = '',
): HTMLButtonElement {
  const node = h('button', `icon-btn ${className}`.trim());
  node.type = 'button';
  node.title = title;
  node.setAttribute('aria-label', title);
  node.innerHTML = iconSvg(name);
  node.addEventListener('click', (event) => {
    event.stopPropagation();
    onClick(event);
  });
  return node;
}

/** Replace `{key}` placeholders with wrapped values in the template for rich text. */
export function richTemplate(template: string, values: Record<string, string>): DocumentFragment {
  const fragment = document.createDocumentFragment();
  const marker = template.replace(/\{(\w+)\}/g, (_match, key: string) =>
    values[key] !== undefined ? `\uE000${key}\uE001` : _match,
  );
  const parts = marker.split(/\uE000(\w+)\uE001/);
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    if (!part) {
      continue;
    }
    if (i % 2 === 1) {
      const strong = document.createElement('strong');
      strong.textContent = values[part] ?? part;
      fragment.append(strong);
    } else {
      fragment.append(document.createTextNode(part));
    }
  }
  return fragment;
}

export function formatDate(iso: string | undefined, locale: string): string {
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
      hour: '2-digit',
      minute: '2-digit',
    }).format(date);
  } catch {
    return date.toLocaleString();
  }
}

// ---------------------------------------------------------------------------
// Popover manager
// ---------------------------------------------------------------------------

interface PopoverState {
  element: HTMLElement;
  cleanup: () => void;
}

let activePopover: PopoverState | null = null;

export function closePopover(): void {
  if (activePopover) {
    const { cleanup } = activePopover;
    activePopover = null;
    cleanup();
  }
}

export function isPopoverOpen(): boolean {
  return activePopover !== null;
}

export function openPopover(options: {
  anchor?: HTMLElement;
  point?: { x: number; y: number };
  content: HTMLElement;
  align?: 'left' | 'right';
  className?: string;
  minWidth?: number;
}): void {
  closePopover();
  const wrapper = h('div', `popover ${options.className ?? ''}`.trim());
  wrapper.setAttribute('role', 'menu');
  if (options.minWidth) {
    wrapper.style.minWidth = `${options.minWidth}px`;
  }
  wrapper.append(options.content);
  document.body.append(wrapper);

  const anchor = options.anchor;
  const rect: DOMRect = anchor
    ? anchor.getBoundingClientRect()
    : {
        left: options.point?.x ?? 0,
        right: options.point?.x ?? 0,
        top: options.point?.y ?? 0,
        bottom: options.point?.y ?? 0,
        width: 0,
        height: 0,
        x: options.point?.x ?? 0,
        y: options.point?.y ?? 0,
        toJSON: () => ({}),
      } as DOMRect;
  const popRect = wrapper.getBoundingClientRect();
  const margin = 8;
  let left =
    options.align === 'right' ? rect.right - popRect.width : rect.left;
  left = Math.max(margin, Math.min(left, window.innerWidth - popRect.width - margin));
  let top = rect.bottom + 4;
  if (top + popRect.height > window.innerHeight - margin) {
    top = Math.max(margin, rect.top - popRect.height - 4);
  }
  wrapper.style.left = `${left}px`;
  wrapper.style.top = `${top}px`;

  const onPointerDown = (event: PointerEvent) => {
    const target = event.target as Node | null;
    if (target && (wrapper.contains(target) || (anchor && anchor.contains(target)))) {
      return;
    }
    closePopover();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closePopover();
    }
  };
  const onViewportChange = () => closePopover();
  // Defer attaching so the click that opened the popover does not close it.
  const timer = window.setTimeout(() => {
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('blur', onViewportChange);
  }, 0);
  document.addEventListener('keydown', onKeyDown, true);

  activePopover = {
    element: wrapper,
    cleanup: () => {
      window.clearTimeout(timer);
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('blur', onViewportChange);
      wrapper.remove();
    },
  };
}

export interface MenuItemOptions {
  label: string;
  icon?: IconName;
  shortcut?: string;
  checked?: boolean;
  danger?: boolean;
  disabled?: boolean;
  onClick?: () => void;
}

export type MenuEntry = MenuItemOptions | 'separator';

export function buildMenu(entries: MenuEntry[]): HTMLElement {
  const menu = h('div', 'menu');
  for (const entry of entries) {
    if (entry === 'separator') {
      menu.append(h('div', 'menu-separator'));
      continue;
    }
    const item = h('button', `menu-item${entry.danger ? ' danger' : ''}`.trim());
    item.type = 'button';
    item.setAttribute('role', 'menuitem');
    if (entry.disabled) {
      item.disabled = true;
    }
    const iconSlot = h('span', 'menu-icon');
    if (entry.checked) {
      iconSlot.append(icon('check'));
    } else if (entry.icon) {
      iconSlot.append(icon(entry.icon));
    }
    item.append(iconSlot);
    item.append(h('span', 'menu-label', entry.label));
    if (entry.shortcut) {
      item.append(h('span', 'menu-shortcut', entry.shortcut));
    }
    item.addEventListener('click', (event) => {
      event.stopPropagation();
      if (entry.disabled) {
        return;
      }
      closePopover();
      entry.onClick?.();
    });
    menu.append(item);
  }
  return menu;
}

// ---------------------------------------------------------------------------
// Toasts
// ---------------------------------------------------------------------------

let toastHost: HTMLElement | null = null;

function ensureToastHost(): HTMLElement {
  if (!toastHost || !document.body.contains(toastHost)) {
    toastHost = h('div', 'toast-host');
    toastHost.setAttribute('aria-live', 'polite');
    document.body.append(toastHost);
  }
  return toastHost;
}

const TOAST_ICONS: Record<Notice['level'], IconName> = {
  info: 'info',
  success: 'success',
  warning: 'warning',
  error: 'error',
};

export function showToast(level: Notice['level'], message: string, duration = 4500): void {
  const host = ensureToastHost();
  const toast = h('div', `toast toast-${level}`);
  toast.setAttribute('role', level === 'error' ? 'alert' : 'status');
  toast.append(icon(TOAST_ICONS[level]));
  toast.append(h('span', 'toast-message', message));
  const close = h('button', 'toast-close');
  close.type = 'button';
  close.setAttribute('aria-label', 'Close');
  close.innerHTML = iconSvg('x');
  close.addEventListener('click', () => toast.remove());
  toast.append(close);
  host.append(toast);
  window.setTimeout(() => {
    toast.classList.add('toast-leaving');
    window.setTimeout(() => toast.remove(), 200);
  }, duration);
}

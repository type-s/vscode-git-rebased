export type IconName =
  | 'chevron-down'
  | 'chevron-up'
  | 'chevron-right'
  | 'list'
  | 'tree'
  | 'folder'
  | 'eye'
  | 'wand'
  | 'x'
  | 'check'
  | 'gear'
  | 'lock'
  | 'arrow-up'
  | 'arrow-down'
  | 'arrow-right'
  | 'apply'
  | 'double-right'
  | 'double-left'
  | 'double-all'
  | 'collapse'
  | 'warning'
  | 'file-conflict'
  | 'revert'
  | 'external'
  | 'edit'
  | 'copy'
  | 'info'
  | 'error'
  | 'success'
  | 'blame'
  | 'compare'
  | 'sparkle'
  | 'dot'
  | 'plus'
  | 'minus'
  | 'sync'
  | 'trash'
  | 'cloud'
  | 'branch'
  | 'history'
  | 'expand'
  | 'ellipsis'
  | 'merge'
  | 'file-added'
  | 'file-modified'
  | 'file-deleted'
  | 'file-renamed'
  | 'file-untracked'
  | 'file-conflicted';

const ICONS: Record<IconName, string> = {
  'chevron-down': '<path d="M4 6l4 4 4-4"/>',
  'chevron-up': '<path d="M4 10l4-4 4 4"/>',
  'chevron-right': '<path d="M6 4l4 4-4 4"/>',
  list: '<path d="M2.5 4h11M2.5 8h11M2.5 12h11"/>',
  tree: '<path d="M2.5 3.8h11M5.4 8h8.1M8.3 12.2h5.2"/>',
  folder:
    '<path d="M2 4.3a1 1 0 0 1 1-1h3l1.4 1.6h5.6a1 1 0 0 1 1 1v5.8a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z"/>',
  eye: '<path d="M1.5 8s2.4-4 6.5-4 6.5 4 6.5 4-2.4 4-6.5 4S1.5 8 1.5 8Z"/><circle cx="8" cy="8" r="1.9"/>',
  wand: '<path d="M2.8 13.2l7.4-7.4"/><path d="M4.6 10.8l1.4 1.4"/><path d="M10.2 1.8v2.2M9.1 2.9h2.2M13.2 6v2.2M12.1 7.1h2.2M12.6 11.4v2.2M11.5 12.5h2.2"/>',
  x: '<path d="M4 4l8 8M12 4l-8 8"/>',
  check: '<path d="M3 8.4l3.2 3.2L13 4.6"/>',
  gear: '<circle cx="8" cy="8" r="2.2"/><path d="M8 1.6v2M8 12.4v2M1.6 8h2M12.4 8h2M3.5 3.5l1.4 1.4M11.1 11.1l1.4 1.4M12.5 3.5l-1.4 1.4M4.9 11.1l-1.4 1.4"/>',
  lock: '<rect x="3.5" y="7" width="9" height="6.5" rx="1.2"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/>',
  'arrow-up': '<path d="M8 13V3M4.5 6.5L8 3l3.5 3.5"/>',
  'arrow-down': '<path d="M8 3v10M4.5 9.5L8 13l3.5-3.5"/>',
  'arrow-right': '<path d="M3 8h10M9.5 4.5L13 8l-3.5 3.5"/>',
  apply: '<path d="M2 4.2h5.5M2 8h3.8M2 11.8h5.5"/><path d="M11 2.8v10.4M8.5 10.5L11 13l2.5-2.5"/>',
  'double-right': '<path d="M3.2 4l4 4-4 4M8.4 4l4 4-4 4"/>',
  'double-left': '<path d="M12.8 4l-4 4 4 4M7.6 4l-4 4 4 4"/>',
  'double-all': '<path d="M1.4 4.4L3.6 8l-2.2 3.6M4.4 4.4L6.6 8l-2.2 3.6M14.6 4.4L12.4 8l2.2 3.6M11.6 4.4L9.4 8l2.2 3.6"/>',
  collapse: '<path d="M4 2.4L8 6l4-3.6M4 13.6L8 10l4 3.6"/>',
  warning: '<path d="M8 2.2l6.1 10.7H1.9z"/><path d="M8 6.4v3.1M8 11.5h.01"/>',
  'file-conflict':
    '<path d="M3 1.6h6.1L13 5.5V14a.5.5 0 0 1-.5.5h-9A.5.5 0 0 1 3 14V2.1a.5.5 0 0 1 .5-.5Z" fill="#4b87f5" stroke="none"/><path d="M9 1.6v3.4a.5.5 0 0 0 .5.5H13" fill="#8db3ff" stroke="none"/><path d="M4.5 11.5V7.1l1.8 2.4 1.8-2.4v4.4" fill="none" stroke="#fff" stroke-width="1.15"/><path d="M10.4 7.2v4M9.1 10.1l1.3 1.3 1.3-1.3" fill="none" stroke="#fff" stroke-width="1.15"/>',
  revert: '<path d="M4.2 6H10a3.6 3.6 0 1 1 0 7.2H6.2"/><path d="M6.6 3.6L4.2 6l2.4 2.4"/>',
  external:
    '<path d="M9 2.5h4.5V7M13.5 2.5L7.2 8.8M11.5 9.5v3.4a.6.6 0 0 1-.6.6H3.6a.6.6 0 0 1-.6-.6V5.1a.6.6 0 0 1 .6-.6h3.5"/>',
  edit: '<path d="M3 13l.7-3.2L10.9 2.6a1 1 0 0 1 1.4 0l1.1 1.1a1 1 0 0 1 0 1.4L6.2 12.3 3 13Z"/><path d="M9.8 3.7l2.5 2.5"/>',
  copy: '<rect x="5.6" y="5.6" width="8" height="8" rx="1.1"/><path d="M10.4 5.6V3.7a1.1 1.1 0 0 0-1.1-1.1H3.7a1.1 1.1 0 0 0-1.1 1.1v5.6a1.1 1.1 0 0 0 1.1 1.1h1.9"/>',
  info: '<circle cx="8" cy="8" r="6"/><path d="M8 7.2v4M8 4.8h.01"/>',
  error: '<circle cx="8" cy="8" r="6"/><path d="M5.8 5.8l4.4 4.4M10.2 5.8l-4.4 4.4"/>',
  success: '<circle cx="8" cy="8" r="6"/><path d="M5.2 8.2l1.9 1.9 3.7-4"/>',
  blame: '<path d="M8 2a4 4 0 0 0-4 4c0 2.5 4 8 4 8s4-5.5 4-8a4 4 0 0 0-4-4Z"/><circle cx="8" cy="6" r="1.3"/>',
  compare: '<rect x="2.5" y="2.5" width="4.4" height="11" rx=".8"/><rect x="9.1" y="2.5" width="4.4" height="11" rx=".8"/>',
  sparkle: '<path d="M8 2l1.3 3.7L13 7l-3.7 1.3L8 12l-1.3-3.7L3 7l3.7-1.3z"/>',
  dot: '<circle cx="8" cy="8" r="2" fill="currentColor" stroke="none"/>',
  plus: '<path d="M8 3.2v9.6M3.2 8h9.6"/>',
  minus: '<path d="M3.2 8h9.6"/>',
  sync: '<path d="M13.2 8a5.2 5.2 0 0 1-9 3.7M2.8 8a5.2 5.2 0 0 1 9-3.7M12.4 2v3H9.4M3.6 14v-3h3"/>',
  trash: '<path d="M3 4.5h10M6.2 4.5V3h3.6v1.5M4.5 4.5l.6 8.1a.8.8 0 0 0 .8.7h4.2a.8.8 0 0 0 .8-.7l.6-8.1M6.7 7v3.8M9.3 7v3.8"/>',
  cloud: '<path d="M4.6 12.6h7.1a2.9 2.9 0 0 0 .4-5.8A4.2 4.2 0 0 0 4 7.6a2.5 2.5 0 0 0 .6 5Z"/>',
  branch: '<circle cx="5" cy="3.6" r="1.7"/><circle cx="5" cy="12.4" r="1.7"/><circle cx="11.5" cy="6" r="1.7"/><path d="M5 5.3v5.4M11.5 7.7c0 2-1.8 2.9-4 2.9H6.7"/>',
  history: '<path d="M2.9 8a5.1 5.1 0 1 0 1.5-3.6M2.6 2.6v2.8h2.8"/><path d="M8 5.1v3.2l2.1 1.2"/>',
  expand: '<path d="M4 5.6L8 1.8l4 3.8M4 10.4L8 14.2l4-3.8"/>',
  ellipsis: '<circle cx="3.4" cy="8" r="1.1" fill="currentColor" stroke="none"/><circle cx="8" cy="8" r="1.1" fill="currentColor" stroke="none"/><circle cx="12.6" cy="8" r="1.1" fill="currentColor" stroke="none"/>',
  merge: '<circle cx="4" cy="3.6" r="1.7"/><circle cx="4" cy="12.4" r="1.7"/><circle cx="12" cy="8" r="1.7"/><path d="M4 5.3v5.4M6.1 4.3c2.3.3 3.5 1.3 4.2 2.6M6.1 11.7c2.3-.3 3.5-1.3 4.2-2.6"/>',
  'file-added': '<path d="M3 1.6h6.1L13 5.5V14a.5.5 0 0 1-.5.5h-9A.5.5 0 0 1 3 14V2.1a.5.5 0 0 1 .5-.5Z" fill="#4cae5a" stroke="none"/><path d="M9 1.6v3.4a.5.5 0 0 0 .5.5H13" fill="#ffffff" fill-opacity=".35" stroke="none"/><text x="8" y="12.4" text-anchor="middle" font-size="7.4" font-weight="700" fill="#ffffff" font-family="Arial, Helvetica, sans-serif">A</text>',
  'file-modified': '<path d="M3 1.6h6.1L13 5.5V14a.5.5 0 0 1-.5.5h-9A.5.5 0 0 1 3 14V2.1a.5.5 0 0 1 .5-.5Z" fill="#4b87f5" stroke="none"/><path d="M9 1.6v3.4a.5.5 0 0 0 .5.5H13" fill="#ffffff" fill-opacity=".35" stroke="none"/><text x="8" y="12.4" text-anchor="middle" font-size="7.4" font-weight="700" fill="#ffffff" font-family="Arial, Helvetica, sans-serif">M</text>',
  'file-deleted': '<path d="M3 1.6h6.1L13 5.5V14a.5.5 0 0 1-.5.5h-9A.5.5 0 0 1 3 14V2.1a.5.5 0 0 1 .5-.5Z" fill="#e55765" stroke="none"/><path d="M9 1.6v3.4a.5.5 0 0 0 .5.5H13" fill="#ffffff" fill-opacity=".35" stroke="none"/><text x="8" y="12.4" text-anchor="middle" font-size="7.4" font-weight="700" fill="#ffffff" font-family="Arial, Helvetica, sans-serif">D</text>',
  'file-renamed': '<path d="M3 1.6h6.1L13 5.5V14a.5.5 0 0 1-.5.5h-9A.5.5 0 0 1 3 14V2.1a.5.5 0 0 1 .5-.5Z" fill="#36a3a3" stroke="none"/><path d="M9 1.6v3.4a.5.5 0 0 0 .5.5H13" fill="#ffffff" fill-opacity=".35" stroke="none"/><text x="8" y="12.4" text-anchor="middle" font-size="7.4" font-weight="700" fill="#ffffff" font-family="Arial, Helvetica, sans-serif">R</text>',
  'file-untracked': '<path d="M3 1.6h6.1L13 5.5V14a.5.5 0 0 1-.5.5h-9A.5.5 0 0 1 3 14V2.1a.5.5 0 0 1 .5-.5Z" fill="#8c8f94" stroke="none"/><path d="M9 1.6v3.4a.5.5 0 0 0 .5.5H13" fill="#ffffff" fill-opacity=".35" stroke="none"/><text x="8" y="12.4" text-anchor="middle" font-size="7.4" font-weight="700" fill="#ffffff" font-family="Arial, Helvetica, sans-serif">?</text>',
  'file-conflicted': '<path d="M3 1.6h6.1L13 5.5V14a.5.5 0 0 1-.5.5h-9A.5.5 0 0 1 3 14V2.1a.5.5 0 0 1 .5-.5Z" fill="#e55765" stroke="none"/><path d="M9 1.6v3.4a.5.5 0 0 0 .5.5H13" fill="#ffffff" fill-opacity=".35" stroke="none"/><text x="8" y="12.4" text-anchor="middle" font-size="7.4" font-weight="700" fill="#ffffff" font-family="Arial, Helvetica, sans-serif">!</text>',
};

export function iconSvg(name: IconName, className = ''): string {
  return `<svg class="icon${className ? ` ${className}` : ''}" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${ICONS[name]}</svg>`;
}

export function iconEl(name: IconName, className = ''): HTMLSpanElement {
  const span = document.createElement('span');
  span.className = `icon-wrap${className ? ` ${className}` : ''}`;
  span.innerHTML = iconSvg(name);
  return span;
}

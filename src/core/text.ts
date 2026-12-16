export interface TextMeta {
  eol: '\n' | '\r\n';
  trailingNewline: boolean;
  bom: boolean;
}

export interface ParsedText {
  lines: string[];
  meta: TextMeta;
}

export function defaultMeta(): TextMeta {
  return { eol: '\n', trailingNewline: true, bom: false };
}

/** Decode UTF-8 text into normalized LF lines plus the original formatting metadata. */
export function decodeText(data: Buffer | string): ParsedText {
  let text = typeof data === 'string' ? data : data.toString('utf8');
  let bom = false;
  if (text.startsWith('\uFEFF')) {
    bom = true;
    text = text.slice(1);
  }
  const crlfCount = (text.match(/\r\n/g) ?? []).length;
  const withoutCrlf = text.replace(/\r\n/g, '');
  const lfCount = (withoutCrlf.match(/\n/g) ?? []).length;
  const eol: '\n' | '\r\n' = crlfCount > lfCount ? '\r\n' : '\n';

  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  let trailingNewline = false;
  let body = normalized;
  if (normalized.endsWith('\n')) {
    trailingNewline = true;
    body = normalized.slice(0, -1);
  }
  const lines = normalized === '' ? [] : body.split('\n');
  return { lines, meta: { eol, trailingNewline, bom } };
}

export function parseMetaOnly(data: Buffer | string): TextMeta {
  return decodeText(data).meta;
}

/** Serialize normalized lines back using the given line ending, trailing newline and BOM. */
export function serializeText(lines: readonly string[], meta: TextMeta): string {
  if (lines.length === 0) {
    return '';
  }
  let body = lines.join(meta.eol);
  if (meta.trailingNewline) {
    body += meta.eol;
  }
  return (meta.bom ? '\uFEFF' : '') + body;
}

/** Validate a remote name against Git reference-name rules (shared by host and webview). */
export function isValidRemoteName(name: string): boolean {
  if (!name) {
    return false;
  }
  if (name === '@' || name.startsWith('-') || name.startsWith('/') || name.endsWith('/')) {
    return false;
  }
  if (name.endsWith('.') || name.endsWith('.lock')) {
    return false;
  }
  if (name.includes('..') || name.includes('@{') || name.includes('//') || name.includes('\\')) {
    return false;
  }
  for (const ch of name) {
    const code = ch.codePointAt(0) ?? 0;
    if (code <= 0x20 || code === 0x7f) {
      return false;
    }
    if ('~^:?*['.includes(ch)) {
      return false;
    }
  }
  for (const part of name.split('/')) {
    if (!part || part.startsWith('.') || part.endsWith('.') || part.endsWith('.lock')) {
      return false;
    }
  }
  return true;
}

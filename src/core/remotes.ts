import { GitError, runGitBuffer, runGitText } from './git';
export { isValidRemoteName } from '../shared/remoteRules';

export const LS_REMOTE_TIMEOUT_MS = 20_000;
export const FETCH_TIMEOUT_MS = 120_000;

export interface UrlCheckResult {
  ok: boolean;
  error?: string;
}

function errorText(error: unknown): string {
  if (error instanceof GitError) {
    return error.stderr || error.message;
  }
  return error instanceof Error ? error.message : String(error);
}

/** Check whether a remote URL is reachable with `git ls-remote` (the IDE's URL access check). */
export async function checkRemoteUrl(
  root: string,
  url: string,
  timeoutMs: number = LS_REMOTE_TIMEOUT_MS,
): Promise<UrlCheckResult> {
  if (url.startsWith('-')) {
    return { ok: false, error: `Invalid remote URL: ${url}` };
  }
  const result = await runGitBuffer(root, ['ls-remote', '--', url], {
    allowFailure: true,
    timeoutMs,
  });
  if (result.code === 0) {
    return { ok: true };
  }
  const stdout = result.stdout.toString('utf8').trim();
  const message = result.stderr || stdout || 'git ls-remote failed';
  return { ok: false, error: message };
}

export async function addRemote(root: string, name: string, url: string): Promise<void> {
  await runGitText(root, ['remote', 'add', '--', name, url]);
}

export async function renameRemote(root: string, oldName: string, newName: string): Promise<void> {
  await runGitText(root, ['remote', 'rename', '--', oldName, newName]);
}

export async function setRemoteUrl(root: string, name: string, url: string): Promise<void> {
  await runGitText(root, ['remote', 'set-url', '--', name, url]);
}

export async function removeRemote(root: string, name: string): Promise<void> {
  await runGitText(root, ['remote', 'remove', '--', name]);
}

export async function fetchRemote(root: string, name: string): Promise<void> {
  await runGitText(root, ['fetch', '--', name], { timeoutMs: FETCH_TIMEOUT_MS });
}

export function describeRemoteError(error: unknown): string {
  return errorText(error);
}

import * as os from 'node:os';
import * as path from 'node:path';
import type * as vscode from 'vscode';

/**
 * Directory shared by every VS Code profile of the same installation, so the
 * open-window list and recent projects are visible across profiles.
 *
 * `context.globalStorageUri` lives under `User/globalStorage/<extension>` for the
 * default profile and `User/profiles/<id>/globalStorage/<extension>` for named
 * profiles. Both resolve to `<User>/.git-rebased`.
 */
export function sharedDataDir(context: vscode.ExtensionContext): string {
  const storage = context.globalStorageUri.fsPath;
  const profileMarker = `${path.sep}profiles${path.sep}`;
  const profileIndex = storage.indexOf(profileMarker);
  if (profileIndex > 0) {
    return path.join(storage.slice(0, profileIndex), '.git-rebased');
  }
  const globalMarker = `${path.sep}globalStorage${path.sep}`;
  const globalIndex = storage.lastIndexOf(globalMarker);
  if (globalIndex > 0) {
    return path.join(storage.slice(0, globalIndex), '.git-rebased');
  }
  const uid = typeof process.getuid === 'function' ? String(process.getuid()) : 'user';
  return path.join(os.tmpdir(), `git-rebased-${uid}`);
}

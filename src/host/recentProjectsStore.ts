import * as vscode from 'vscode';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import {
  addRecentProject,
  normalizeRecentProjects,
  removeRecentProject,
  type RecentProject,
  type RecentProjectInput,
} from '../core/recentProjects';
import { sharedDataDir } from './sharedStorage';

/**
 * Shared recent-project list stored under `<User>/.git-rebased` so every VS Code
 * window and profile of this installation sees the same history.
 */
export class RecentProjectsStore {
  private readonly filePath: string;
  private readonly legacyFilePath: string;

  constructor(context: vscode.ExtensionContext) {
    this.filePath = path.join(sharedDataDir(context), 'recent-projects.json');
    this.legacyFilePath = path.join(context.globalStorageUri.fsPath, 'recent-projects.json');
  }

  async list(): Promise<RecentProject[]> {
    try {
      const text = await fs.readFile(this.filePath, 'utf8');
      return normalizeRecentProjects(JSON.parse(text));
    } catch {
      // Fall back to the per-profile file from earlier versions and migrate it.
      try {
        const text = await fs.readFile(this.legacyFilePath, 'utf8');
        const list = normalizeRecentProjects(JSON.parse(text));
        if (list.length > 0) {
          await this.write(list).catch(() => undefined);
        }
        return list;
      } catch {
        return [];
      }
    }
  }

  async record(entry: RecentProjectInput): Promise<RecentProject[]> {
    const list = await this.list();
    const next = addRecentProject(list, entry);
    await this.write(next);
    return next;
  }

  async remove(uri: string): Promise<RecentProject[]> {
    const list = await this.list();
    const next = removeRecentProject(list, uri);
    await this.write(next);
    return next;
  }

  private async write(list: RecentProject[]): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    const temp = `${this.filePath}.${process.pid}.tmp`;
    await fs.writeFile(temp, `${JSON.stringify({ projects: list }, null, 2)}\n`, 'utf8');
    try {
      await fs.rename(temp, this.filePath);
    } catch (error) {
      await fs.rm(temp, { force: true });
      throw error;
    }
  }
}

/** The project represented by the current window, if it has a folder or workspace. */
export function currentWorkspaceProject(): RecentProjectInput | undefined {
  const workspaceFile = vscode.workspace.workspaceFile;
  if (workspaceFile && workspaceFile.scheme !== 'untitled') {
    const fsPath = workspaceFile.fsPath || workspaceFile.path;
    const base = path.basename(fsPath).replace(/\.code-workspace$/i, '');
    const name = vscode.workspace.name || base || workspaceFile.toString();
    return { uri: workspaceFile.toString(), name, kind: 'workspace' };
  }
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length !== 1) {
    return undefined;
  }
  const folder = folders[0];
  const fsPath = folder.uri.fsPath || folder.uri.path;
  const name = vscode.workspace.name || path.basename(fsPath) || folder.uri.toString();
  return { uri: folder.uri.toString(), name, kind: 'folder' };
}

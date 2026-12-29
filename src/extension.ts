import * as vscode from 'vscode';
import { AppController } from './host/controller';

let controller: AppController | undefined;

function rootFromArg(arg: unknown): string | undefined {
  if (typeof arg === 'string') {
    return arg;
  }
  if (arg && typeof arg === 'object' && 'root' in arg) {
    const root = (arg as { root?: unknown }).root;
    if (typeof root === 'string') {
      return root;
    }
  }
  return undefined;
}

export interface GitRebasedApi {
  controller: AppController;
}

export async function activate(context: vscode.ExtensionContext): Promise<GitRebasedApi> {
  const app = new AppController(context);
  controller = app;
  context.subscriptions.push(app);

  const register = (id: string, handler: (...args: unknown[]) => unknown) => {
    context.subscriptions.push(vscode.commands.registerCommand(id, handler));
  };

  register('gitRebased.showConflicts', (arg) => app.showConflicts(rootFromArg(arg)));
  register('gitRebased.resolveFile', (arg) => app.commandResolveFile(arg));
  register('gitRebased.resolveSimpleConflicts', () => app.commandResolveSimpleConflicts());
  register('gitRebased.acceptYours', (arg) => app.commandAcceptYours(arg));
  register('gitRebased.acceptTheirs', (arg) => app.commandAcceptTheirs(arg));
  register('gitRebased.finishOperation', () => app.commandFinishOperation());
  register('gitRebased.abortOperation', (arg) => app.abortOperation(rootFromArg(arg), 'command'));
  register('gitRebased.refresh', () => app.commandRefresh());
  register('gitRebased.tree.resolveFile', (arg) => app.commandResolveFile(arg));
  register('gitRebased.tree.acceptYours', (arg) => app.commandAcceptYours(arg));
  register('gitRebased.tree.acceptTheirs', (arg) => app.commandAcceptTheirs(arg));
  register('gitRebased.tree.revert', (arg) => app.commandRevert(arg));
  register('gitRebased.tree.openFile', (arg) => app.commandOpenFile(arg));
  register('gitRebased.remotes.manage', () => app.commandManageRemotes());
  register('gitRebased.branches.manage', (arg) => app.commandManageBranches(arg));
  register('gitRebased.branches.create', () => app.commandCreateBranch());
  register('gitRebased.branches.filter', () => app.commandFilterBranches());
  register('gitRebased.branches.refresh', () => app.commandRefreshBranches());
  register('gitRebased.merge', () => app.commandMergeBranch());
  register('gitRebased.remotes.add', (arg) => app.commandAddRemote(arg));
  register('gitRebased.remotes.tree.edit', (arg) => app.commandEditRemote(arg));
  register('gitRebased.remotes.tree.remove', (arg) => app.commandRemoveRemote(arg));
  register('gitRebased.remotes.tree.fetch', (arg) => app.commandFetchRemote(arg));
  register('gitRebased.remotes.tree.copyUrl', (arg) => app.commandCopyRemoteUrl(arg));
  register('gitRebased.remotes.refresh', () => app.commandRefresh());
  register('gitRebased.openGitView', () => app.commandOpenGitView());
  register('gitRebased.openHistoryView', () => app.commandOpenHistoryView());
  register('gitRebased.history.refresh', () => app.commandRefreshHistory());
  register('gitRebased.history.scrollToTop', () => app.commandScrollHistoryToTop());
  register('gitRebased.history.reviewNativeMerge', () => app.commandReviewNativeMerge());
  register('gitRebased.quick.fetch', (arg) => app.commandQuickFetch(arg));
  register('gitRebased.quick.pull', (arg) => app.commandQuickPull(arg));
  register('gitRebased.quick.push', (arg) => app.commandQuickPush(arg));
  register('gitRebased.quick.commit', (arg) => app.commandQuickCommit(arg));
  register('gitRebased.projects.switch', () => app.commandProjectsSwitch());
  register('gitRebased.projects.useTitleBar', () => app.commandProjectsUseTitleBar());

  await app.initialize();
  return { controller: app };
}

export function deactivate(): void {
  controller?.dispose();
  controller = undefined;
}

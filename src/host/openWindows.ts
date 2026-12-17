import * as vscode from 'vscode';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { sharedDataDir } from './sharedStorage';

export interface OpenWindowInfo {
  id: string;
  pid: number;
  name: string;
  uri?: string;
  kind?: 'folder' | 'workspace';
  startedAt: number;
  updatedAt: number;
  lastActiveAt: number;
}

const HEARTBEAT_MS = 5000;
const STALE_MS = 20000;

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function parseWindowInfo(text: string): OpenWindowInfo | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const value = raw as Record<string, unknown>;
  if (typeof value.id !== 'string' || typeof value.pid !== 'number') {
    return null;
  }
  const uri = typeof value.uri === 'string' && value.uri ? value.uri : undefined;
  return {
    id: value.id,
    pid: value.pid,
    name: typeof value.name === 'string' ? value.name : '',
    ...(uri ? { uri } : {}),
    kind: value.kind === 'workspace' ? 'workspace' : uri ? 'folder' : undefined,
    startedAt: typeof value.startedAt === 'number' ? value.startedAt : 0,
    updatedAt: typeof value.updatedAt === 'number' ? value.updatedAt : 0,
    lastActiveAt:
      typeof value.lastActiveAt === 'number'
        ? value.lastActiveAt
        : typeof value.updatedAt === 'number'
          ? value.updatedAt
          : 0,
  };
}

/**
 * Cross-window presence registry in the extension's global storage. Each VS Code
 * window writes a small JSON file while the extension is active; the project
 * switcher menu reads all fresh entries to list the currently open windows.
 */
export class OpenWindowsRegistry implements vscode.Disposable {
  private readonly dir: string;
  private readonly id: string;
  private readonly pid = process.pid;
  private readonly startedAt = Date.now();
  private self: OpenWindowInfo;
  private timer: NodeJS.Timeout | null = null;
  private disposed = false;

  constructor(context: vscode.ExtensionContext) {
    this.dir = path.join(sharedDataDir(context), 'open-windows');
    this.id = `${this.pid}-${this.startedAt.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    this.self = {
      id: this.id,
      pid: this.pid,
      name: '',
      startedAt: this.startedAt,
      updatedAt: this.startedAt,
      lastActiveAt: this.startedAt,
    };
  }

  get selfId(): string {
    return this.id;
  }

  start(): void {
    if (this.timer || this.disposed) {
      return;
    }
    void this.writeSelf();
    this.timer = setInterval(() => {
      void this.writeSelf();
    }, HEARTBEAT_MS);
    this.timer.unref?.();
  }

  updateWorkspace(info: { name: string; uri?: string; kind?: 'folder' | 'workspace' }): void {
    if (this.disposed) {
      return;
    }
    this.self = {
      ...this.self,
      name: info.name,
      uri: info.uri,
      kind: info.uri ? info.kind : undefined,
    };
    void this.writeSelf();
  }

  touch(): void {
    if (this.disposed) {
      return;
    }
    this.self = { ...this.self, lastActiveAt: Date.now(), updatedAt: Date.now() };
    void this.writeSelf();
  }

  async list(): Promise<OpenWindowInfo[]> {
    const now = Date.now();
    let files: string[] = [];
    try {
      files = await fs.readdir(this.dir);
    } catch {
      files = [];
    }
    const windows = new Map<string, OpenWindowInfo>();
    for (const file of files) {
      if (!file.endsWith('.json')) {
        continue;
      }
      const full = path.join(this.dir, file);
      try {
        const parsed = parseWindowInfo(await fs.readFile(full, 'utf8'));
        if (!parsed) {
          continue;
        }
        const selfFile = parsed.id === this.id;
        const stale = now - parsed.updatedAt > STALE_MS;
        const dead = !selfFile && parsed.pid !== this.pid && !isProcessAlive(parsed.pid);
        if (!selfFile && (stale || dead)) {
          void fs.rm(full, { force: true }).catch(() => undefined);
          continue;
        }
        windows.set(parsed.id, parsed);
      } catch {
        // Ignore entries that vanished or are being rewritten.
      }
    }
    if (!this.disposed) {
      windows.set(this.id, this.self);
    }
    return [...windows.values()].sort(
      (a, b) => b.lastActiveAt - a.lastActiveAt || a.startedAt - b.startedAt,
    );
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    void fs.rm(path.join(this.dir, `${this.id}.json`), { force: true }).catch(() => undefined);
  }

  private async writeSelf(): Promise<void> {
    if (this.disposed) {
      return;
    }
    this.self = { ...this.self, updatedAt: Date.now() };
    try {
      await fs.mkdir(this.dir, { recursive: true });
      const file = path.join(this.dir, `${this.id}.json`);
      const temp = `${file}.tmp`;
      await fs.writeFile(temp, JSON.stringify(this.self), 'utf8');
      await fs.rename(temp, file);
    } catch {
      // Presence files are best effort; the menu still works without them.
    }
  }
}

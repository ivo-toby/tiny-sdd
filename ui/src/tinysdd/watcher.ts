import { watch } from 'node:fs';
import { stat } from 'node:fs/promises';
import { diffEvents, scanProject, type DirectorySpec, type WatchEvent } from './scan.js';

export type { WatchEvent };

const DEFAULT_DEBOUNCE_MS = 150;
const DEFAULT_RESCAN_MS = 30_000;

export interface ProjectWatcherOptions {
  /** Quiet time after the last file system event before the files are compared. Default 150. */
  readonly debounceMs?: number;
  /** Safety net: fs.watch misses events on some file systems, so everything is compared this often. Default 30000. */
  readonly rescanMs?: number;
  /** Defaults to fs.watch. */
  readonly watchFn?: WatchFn;
}

export type WatchListener = (event: WatchEvent) => void;

/** What the watcher needs from fs.watch; a test passes its own to count handles or to switch fs.watch off. */
export interface DirectoryHandle {
  close(): void;
  on(event: 'error', listener: () => void): unknown;
}

export type WatchFn = (path: string, onChange: (name: string | null) => void) => DirectoryHandle;

const fsWatch: WatchFn = (path, onChange) =>
  watch(path, { persistent: false }, (_event, name) => {
    onChange(name);
  });

export interface ProjectWatcher {
  subscribe(listener: WatchListener): () => void;
  /** Compares the files now, without waiting for the debounce, and emits what changed. */
  scanNow(): Promise<void>;
  /** Releases every fs.watch handle and timer. Safe to call twice. */
  close(): void;
}

interface Attached {
  readonly watcher: DirectoryHandle;
  readonly inode: number;
}

async function inodeOf(path: string): Promise<number | undefined> {
  try {
    return (await stat(path)).ino;
  } catch {
    return undefined;
  }
}

/**
 * Events come from comparing `mtime:size` of the watched files, not from the
 * names fs.watch reports. fs.watch and the periodic rescan only say "look
 * again", which keeps one event per change however the CLI wrote the file and
 * makes a missed fs.watch event cost one rescan interval.
 */
class DirectoryWatcher implements ProjectWatcher {
  private readonly listeners = new Set<WatchListener>();
  private readonly attached = new Map<string, Attached>();
  private readonly rescan: NodeJS.Timeout;
  private known: ReadonlyMap<string, string> = new Map();
  private debounce: NodeJS.Timeout | undefined;
  private scanning: Promise<void> | undefined;
  private again = false;
  private closed = false;

  constructor(
    private readonly projectPath: string,
    private readonly debounceMs: number,
    rescanMs: number,
    private readonly watchFn: WatchFn,
  ) {
    this.rescan = setInterval(() => {
      this.schedule();
    }, rescanMs);
    this.rescan.unref();
  }

  async start(): Promise<void> {
    const first = await scanProject(this.projectPath);
    this.known = first.signatures;
    await this.syncWatchers(first.directories);
  }

  subscribe(listener: WatchListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async scanNow(): Promise<void> {
    if (this.scanning !== undefined) {
      this.again = true;
      await this.scanning;
      return;
    }
    this.scanning = this.scanOnce().finally(() => {
      this.scanning = undefined;
    });
    await this.scanning;
    if (this.again) {
      this.again = false;
      this.schedule();
    }
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.debounce);
    clearInterval(this.rescan);
    for (const path of [...this.attached.keys()]) {
      this.detach(path);
    }
    this.listeners.clear();
  }

  private schedule(): void {
    if (this.closed) {
      return;
    }
    clearTimeout(this.debounce);
    this.debounce = setTimeout(() => {
      void this.scanNow();
    }, this.debounceMs);
    this.debounce.unref();
  }

  private async scanOnce(): Promise<void> {
    const result = await scanProject(this.projectPath);
    if (this.closed) {
      return;
    }
    const events = diffEvents(this.known, result.signatures);
    this.known = result.signatures;
    await this.syncWatchers(result.directories);
    for (const event of events) {
      for (const listener of [...this.listeners]) {
        listener(event);
      }
    }
  }

  private detach(path: string): void {
    this.attached.get(path)?.watcher.close();
    this.attached.delete(path);
  }

  private async syncWatchers(directories: DirectorySpec[]): Promise<void> {
    const wanted = new Set(directories.map((spec) => spec.path));
    for (const path of [...this.attached.keys()].filter((item) => !wanted.has(item))) {
      this.detach(path);
    }
    await Promise.all(directories.map((spec) => this.attach(spec)));
  }

  /** A directory that was deleted and recreated has a new inode, so its old handle is replaced. */
  private async attach(spec: DirectorySpec): Promise<void> {
    const inode = await inodeOf(spec.path);
    if (inode === undefined || this.attached.get(spec.path)?.inode === inode || this.closed) {
      return;
    }
    this.detach(spec.path);
    try {
      const watcher = this.watchFn(spec.path, (name) => {
        if (name === null || spec.accepts(name)) {
          this.schedule();
        }
      });
      watcher.on('error', () => {
        this.detach(spec.path);
        this.schedule();
      });
      this.attached.set(spec.path, { watcher, inode });
    } catch {
      // The directory vanished between the stat and the watch; the next scan retries.
    }
  }
}

export async function createProjectWatcher(projectPath: string, options: ProjectWatcherOptions = {}): Promise<ProjectWatcher> {
  const watcher = new DirectoryWatcher(projectPath, options.debounceMs ?? DEFAULT_DEBOUNCE_MS, options.rescanMs ?? DEFAULT_RESCAN_MS, options.watchFn ?? fsWatch);
  await watcher.start();
  return watcher;
}

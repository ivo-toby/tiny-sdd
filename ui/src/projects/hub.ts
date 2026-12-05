import { mkdirSync } from 'node:fs';
import { describeError, type Failure } from '../result.js';
import type { ProjectState } from '../tinysdd/snapshot.js';
import type { ProjectWatcherOptions } from '../tinysdd/watcher.js';
import { watchDirectory, type ChangeTrigger } from './change-trigger.js';
import type { EventLog } from './event-log.js';
import { startLiveProject, type LiveProject } from './live-project.js';
import { loadRegistry, REGISTRY_FILE_NAME } from './registry.js';
import { validateProjectPath, type ProjectRef } from './validate.js';

export type HubProject =
  | { readonly ref: ProjectRef; readonly available: true; readonly state: ProjectState; readonly events: EventLog }
  | { readonly ref: ProjectRef; readonly available: false; readonly reason: Failure };

export interface ProjectHub {
  /** Registry order. */
  list(): HubProject[];
  get(id: string): HubProject | undefined;
  /** Re-reads the registry now; resolves when the daemon follows it. */
  reload(): Promise<void>;
  /** Checks every unavailable project again now. */
  revalidate(): Promise<void>;
  close(): Promise<void>;
}

export interface HubOptions {
  readonly dataDir: string;
  readonly binaryPath: string;
  readonly announce?: (line: string) => void;
  /** How often unavailable projects are checked again. Default 60000. */
  readonly revalidateMs?: number;
  /** Quiet time after a registry or folder change. Default 150. */
  readonly debounceMs?: number;
  /** Safety net for a registry change fs.watch missed. Default 30000. */
  readonly registryRescanMs?: number;
  readonly watcher?: ProjectWatcherOptions;
  readonly eventBuffer?: number;
}

class Slot {
  /** The check underway, so a caller who asks for one while it runs can wait for it. */
  running: Promise<void> | undefined;
  private again = false;

  constructor(
    public project: HubProject,
    readonly live: LiveProject | undefined,
    readonly folder: ChangeTrigger | undefined,
  ) {}

  update(project: HubProject): void {
    this.project = project;
  }

  /** A check was asked for while one ran: that one may have read the folder before the change, so go again. */
  askAgain(): void {
    this.again = true;
  }

  takeAgain(): boolean {
    const asked = this.again;
    this.again = false;
    return asked;
  }
}

const DEFAULT_REVALIDATE_MS = 60_000;
const DEFAULT_DEBOUNCE_MS = 150;
const DEFAULT_REGISTRY_RESCAN_MS = 30_000;
const PRIVATE_DIR_MODE = 0o700;

class Hub implements ProjectHub {
  private readonly slots = new Map<string, Slot>();
  private order: string[] = [];
  private queue: Promise<void> = Promise.resolve();
  private shut = false;
  private registryWatch: ChangeTrigger | undefined;
  private revalidateTimer: NodeJS.Timeout | undefined;
  private registryProblem = '';

  constructor(private readonly options: HubOptions) {}

  async start(): Promise<void> {
    const { dataDir } = this.options;
    try {
      mkdirSync(dataDir, { recursive: true, mode: PRIVATE_DIR_MODE });
    } catch (error) {
      this.say(`cannot create ${dataDir}: ${describeError(error)}`);
    }
    await this.reload();
    this.registryWatch = watchDirectory(dataDir, (name) => name === REGISTRY_FILE_NAME, () => void this.reload(), {
      debounceMs: this.options.debounceMs ?? DEFAULT_DEBOUNCE_MS,
      rescanMs: this.options.registryRescanMs ?? DEFAULT_REGISTRY_RESCAN_MS,
    });
    this.revalidateTimer = setInterval(() => void this.revalidate(), this.options.revalidateMs ?? DEFAULT_REVALIDATE_MS);
    this.revalidateTimer.unref();
  }

  list(): HubProject[] {
    return this.order.flatMap((id) => {
      const slot = this.slots.get(id);
      return slot === undefined ? [] : [slot.project];
    });
  }

  get(id: string): HubProject | undefined {
    return this.slots.get(id)?.project;
  }

  reload(): Promise<void> {
    this.queue = this.queue.then(() => this.syncRegistry());
    return this.queue;
  }

  async revalidate(): Promise<void> {
    await Promise.all([...this.slots.keys()].map((id) => this.recheck(id)));
  }

  async close(): Promise<void> {
    this.shut = true;
    this.registryWatch?.close();
    clearInterval(this.revalidateTimer);
    await this.queue;
    for (const id of [...this.slots.keys()]) {
      this.drop(id);
    }
  }

  private stopped(): boolean {
    return this.shut;
  }

  private say(line: string): void {
    this.options.announce?.(line);
  }

  /** Never rejects: a problem is announced and the daemon keeps what it has. */
  private async syncRegistry(): Promise<void> {
    const loaded = loadRegistry(this.options.dataDir);
    if (!loaded.ok) {
      if (loaded.error.message !== this.registryProblem) {
        this.registryProblem = loaded.error.message;
        this.say(`project registry unusable: ${loaded.error.code}: ${loaded.error.message}`);
      }
      return;
    }
    this.registryProblem = '';
    const refs = loaded.value.projects;
    const wanted = new Set(refs.map((ref) => ref.id));
    for (const id of [...this.slots.keys()].filter((known) => !wanted.has(known))) {
      this.drop(id);
    }
    await Promise.all(refs.map((ref) => this.follow(ref)));
    this.order = refs.map((ref) => ref.id);
  }

  private async follow(ref: ProjectRef): Promise<void> {
    const slot = this.slots.get(ref.id);
    if (slot?.project.ref.path === ref.path) {
      slot.update({ ...slot.project, ref });
      return;
    }
    if (slot !== undefined) {
      this.drop(ref.id);
    }
    const validated = await validateProjectPath(ref.path, this.options.binaryPath);
    if (this.stopped()) {
      return;
    }
    if (validated.ok) {
      await this.activate(ref, undefined);
    } else {
      this.park(ref, validated.error, undefined);
    }
  }

  private async activate(ref: ProjectRef, previous: Slot | undefined): Promise<void> {
    const started = await startLiveProject(ref.path, this.options);
    if (!started.ok) {
      this.park(ref, started.error, previous);
      return;
    }
    const { state, events } = started.value;
    if (this.stopped() || (previous !== undefined && this.slots.get(ref.id) !== previous)) {
      started.value.close();
      return;
    }
    previous?.folder?.close();
    this.slots.set(ref.id, new Slot({ ref, available: true, state, events }, started.value, undefined));
    this.say(`project ${ref.id} (${ref.path}) available`);
  }

  private park(ref: ProjectRef, reason: Failure, previous: Slot | undefined): void {
    const before = this.slots.get(ref.id)?.project;
    if (previous === undefined && !this.stopped()) {
      const folder = watchDirectory(ref.path, () => true, () => void this.recheck(ref.id), {
        debounceMs: this.options.debounceMs ?? DEFAULT_DEBOUNCE_MS,
      });
      this.slots.set(ref.id, new Slot({ ref, available: false, reason }, undefined, folder));
    } else if (previous !== undefined) {
      previous.update({ ref, available: false, reason });
    }
    if (before === undefined || before.available || before.reason.code !== reason.code) {
      this.say(`project ${ref.id} (${ref.path}) unavailable: ${reason.code}: ${reason.message}`);
    }
  }

  private recheck(id: string): Promise<void> {
    const slot = this.slots.get(id);
    if (slot === undefined || slot.project.available || this.stopped()) {
      return Promise.resolve();
    }
    if (slot.running !== undefined) {
      slot.askAgain();
      return slot.running;
    }
    slot.running = this.checkUntilQuiet(id, slot).finally(() => {
      slot.running = undefined;
    });
    return slot.running;
  }

  private async checkUntilQuiet(id: string, slot: Slot): Promise<void> {
    do {
      await this.checkOnce(id, slot);
    } while (slot.takeAgain() && this.slots.get(id) === slot && !slot.project.available && !this.stopped());
  }

  private async checkOnce(id: string, slot: Slot): Promise<void> {
    const { ref } = slot.project;
    const validated = await validateProjectPath(ref.path, this.options.binaryPath);
    if (this.slots.get(id) !== slot || this.stopped()) {
      return;
    }
    if (validated.ok) {
      await this.activate(ref, slot);
    } else {
      this.park(ref, validated.error, slot);
    }
  }

  private drop(id: string): void {
    const slot = this.slots.get(id);
    slot?.live?.close();
    slot?.folder?.close();
    this.slots.delete(id);
  }
}

export async function createProjectHub(options: HubOptions): Promise<ProjectHub> {
  const hub = new Hub(options);
  await hub.start();
  return hub;
}

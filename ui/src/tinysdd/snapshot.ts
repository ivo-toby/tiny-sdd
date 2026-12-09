import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { TinysddClient } from './client.js';
import type { Failure } from '../result.js';
import { readLaunches } from './launches.js';
import { ledgerFeatures } from './ledger-features.js';
import { createTitleReader, type TitleReader } from './titles.js';
import type { FeatureAcceptance, FeatureReport, Launch, NextAction, Task, UsageTotals, WorkerInfo } from './types.js';
import type { ProjectWatcher, WatchEvent } from './watcher.js';

export type SnapshotPart = 'tasks' | 'next' | 'launches' | 'usage' | 'reviews' | 'features' | 'error';
type RefreshGroup = 'tasks' | 'launches' | 'usage';

export interface SnapshotError {
  /** The group whose refresh failed. */
  readonly part: RefreshGroup;
  readonly failure: Failure;
  readonly at: string;
}

export interface ProjectSnapshot {
  readonly tasks: readonly Task[];
  readonly next: NextAction | null;
  readonly launches: readonly Launch[];
  /** The workers of the project config by name; the last good read is kept when `config show` fails. */
  readonly workers: Readonly<Record<string, WorkerInfo>>;
  /** Usage totals per feature that has tasks or ledger entries. */
  readonly usage: Readonly<Record<string, UsageTotals>>;
  /** Acceptance state per feature that has tasks, from the same reports as `usage`. */
  readonly features: Readonly<Record<string, FeatureAcceptance>>;
  /** Time of the last successful refresh of any part; null before the first. */
  readonly refreshedAt: string | null;
  /** The last failed refresh; cleared when the same group refreshes successfully. */
  readonly lastError: SnapshotError | null;
}

export type SnapshotListener = (parts: readonly SnapshotPart[]) => void;

export interface ProjectState {
  snapshot(): ProjectSnapshot;
  /** Refreshes everything; overlapping calls share one run per group. */
  refresh(): Promise<void>;
  /** The listener gets the parts whose content changed. */
  subscribe(listener: SnapshotListener): () => void;
  /** Stops listening to the watcher. The watcher itself belongs to the caller. */
  close(): void;
}

export interface ProjectStateOptions {
  readonly now?: () => Date;
}

const EMPTY: ProjectSnapshot = { tasks: [], next: null, launches: [], workers: {}, usage: {}, features: {}, refreshedAt: null, lastError: null };

/** One run at a time; calls during a run share a single follow-up run. `run` must not reject. */
function coalesced(run: () => Promise<void>): () => Promise<void> {
  let inFlight: Promise<void> | undefined;
  let followUp: Promise<void> | undefined;
  const trigger = (): Promise<void> => {
    if (inFlight === undefined) {
      inFlight = run().finally(() => {
        inFlight = undefined;
      });
      return inFlight;
    }
    followUp ??= inFlight.then(() => {
      followUp = undefined;
      return trigger();
    });
    return followUp;
  };
  return trigger;
}

async function fileSignature(path: string): Promise<string> {
  try {
    const info = await stat(path);
    return `${String(info.mtimeMs)}:${String(info.size)}`;
  } catch {
    return 'none';
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

function differs(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) !== JSON.stringify(b);
}

function changedParts(before: ProjectSnapshot, after: ProjectSnapshot): SnapshotPart[] {
  const checks: [SnapshotPart, unknown, unknown][] = [
    ['tasks', [before.tasks, before.workers], [after.tasks, after.workers]],
    ['next', before.next, after.next],
    ['launches', before.launches, after.launches],
    ['usage', [before.usage, before.features], [after.usage, after.features]],
    ['error', before.lastError, after.lastError],
  ];
  return checks.filter(([, left, right]) => differs(left, right)).map(([part]) => part);
}

function featureAcceptance(report: FeatureReport): FeatureAcceptance {
  return { accepted: report.accepted, stale: report.stale, eligible: report.eligible };
}

class ProjectStateImpl implements ProjectState {
  private current: ProjectSnapshot = EMPTY;
  private closed = false;
  private readonly listeners = new Set<SnapshotListener>();
  private readonly unsubscribe: () => void;
  private readonly titles: TitleReader;
  private configSignature = '';
  private readonly refreshTasks = coalesced(() => this.loadTasks());
  private readonly refreshLaunches = coalesced(() => this.loadLaunches());
  private readonly refreshUsage = coalesced(() => this.loadUsage());

  constructor(
    private readonly projectPath: string,
    private readonly client: TinysddClient,
    watcher: ProjectWatcher,
    private readonly now: () => Date,
  ) {
    this.titles = createTitleReader(projectPath);
    this.unsubscribe = watcher.subscribe((event) => {
      this.onEvent(event);
    });
  }

  snapshot(): ProjectSnapshot {
    return this.current;
  }

  async refresh(): Promise<void> {
    await this.refreshTasks();
    await Promise.all([this.refreshLaunches(), this.refreshUsage()]);
  }

  subscribe(listener: SnapshotListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  close(): void {
    this.closed = true;
    this.unsubscribe();
    this.listeners.clear();
  }

  private onEvent(event: WatchEvent): void {
    if (event.type === 'tasks-changed') {
      void this.refreshTasks().then(this.refreshUsage);
    } else if (event.type === 'usage-changed' || event.type === 'run-finished') {
      void this.refreshUsage();
    } else if (event.type === 'launch-changed' || event.type === 'run-started') {
      void this.refreshLaunches();
    }
  }

  private errorAfter(group: RefreshGroup, failure: Failure | undefined): SnapshotError | null {
    if (failure !== undefined) {
      return { part: group, failure, at: this.now().toISOString() };
    }
    return this.current.lastError?.part === group ? null : this.current.lastError;
  }

  private apply(next: Partial<ProjectSnapshot>, group: RefreshGroup, failure?: Failure): void {
    const refreshedAt = failure === undefined ? this.now().toISOString() : this.current.refreshedAt;
    const updated: ProjectSnapshot = { ...this.current, ...next, lastError: this.errorAfter(group, failure), refreshedAt };
    const changed = changedParts(this.current, updated);
    this.current = updated;
    if (changed.length > 0 && !this.closed) {
      for (const listener of [...this.listeners]) {
        listener(changed);
      }
    }
  }

  private async loadTasks(): Promise<void> {
    // A project that was initialised but never used has no runs directory; the CLI would answer with an empty list anyway.
    if (!(await exists(join(this.projectPath, '.tinysdd', 'runs')))) {
      this.apply({ tasks: [], next: null, usage: {}, features: {} }, 'tasks');
      return;
    }
    const result = await this.client.next(this.projectPath);
    if (result.ok) {
      const [tasks, workers] = await Promise.all([this.titles.withTitles(result.value.tasks), this.loadWorkers()]);
      this.apply({ tasks, next: result.value.next, workers }, 'tasks');
    } else {
      this.apply({}, 'tasks', result.error);
    }
  }

  /**
   * The workers change only when a config file does, so `config show` runs again only then.
   * A failed read keeps what was known: the page then just shows no model.
   */
  private async loadWorkers(): Promise<Readonly<Record<string, WorkerInfo>>> {
    const config = join(this.projectPath, '.tinysdd');
    const signature = (await Promise.all(['config.json', 'config.local.json'].map((name) => fileSignature(join(config, name))))).join('|');
    if (signature === this.configSignature) {
      return this.current.workers;
    }
    const result = await this.client.workers(this.projectPath);
    if (!result.ok) {
      return this.current.workers;
    }
    this.configSignature = signature;
    return result.value;
  }

  private async loadLaunches(): Promise<void> {
    const result = await readLaunches(this.projectPath);
    if (result.ok) {
      this.apply({ launches: result.value }, 'launches');
    } else {
      this.apply({}, 'launches', result.error);
    }
  }

  private async loadUsage(): Promise<void> {
    const features = new Set<string>();
    for (const task of this.current.tasks) {
      if (task.feature !== null) {
        features.add(task.feature);
      }
    }
    // The ledger names the features of the product steps too (#273), which have no task before their parts are made.
    for (const name of await ledgerFeatures(this.projectPath)) {
      features.add(name);
    }
    const usage: Record<string, UsageTotals> = {};
    const acceptance: Record<string, FeatureAcceptance> = {};
    let failure: Failure | undefined;
    for (const feature of [...features].sort()) {
      const result = await this.client.usageReport(this.projectPath, feature);
      const kept = result.ok ? result.value.totals : this.current.usage[feature];
      const state = result.ok ? featureAcceptance(result.value) : this.current.features[feature];
      failure = result.ok ? failure : result.error;
      if (kept !== undefined) {
        usage[feature] = kept;
      }
      if (state !== undefined) {
        acceptance[feature] = state;
      }
    }
    this.apply({ usage, features: acceptance }, 'usage', failure);
  }
}

/**
 * The initial refresh is done when the promise resolves. The watcher stays
 * the caller's to close.
 */
export async function createProjectState(
  projectPath: string,
  client: TinysddClient,
  watcher: ProjectWatcher,
  options: ProjectStateOptions = {},
): Promise<ProjectState> {
  const state = new ProjectStateImpl(projectPath, client, watcher, options.now ?? ((): Date => new Date()));
  await state.refresh();
  return state;
}

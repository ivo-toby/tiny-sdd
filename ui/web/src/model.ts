import type { FeatureSnapshotData } from '../../src/api/feature-contract.js';
import type { ReviewSnapshotData } from '../../src/api/review-contract.js';
import type { FeatureAcceptance, Launch, NextAction, Task, UsageTotals, WorkerInfo } from '../../src/api/contract.js';

/** What the derivations read from a project snapshot. */
export interface ProjectView {
  /** Absolute path of the project, used in the commands. */
  readonly path: string;
  readonly tasks: readonly Task[];
  readonly next: NextAction | null;
  readonly launches: readonly Launch[];
  readonly workers: Readonly<Record<string, WorkerInfo>>;
  readonly features: Readonly<Record<string, FeatureAcceptance>>;
  readonly usage: Readonly<Record<string, UsageTotals>>;
  /** The review loop's settings and state; absent or null when the daemon sent none. */
  readonly review?: ReviewSnapshotData | null;
  /** The document loop's part (what waits for the operator); absent or null when the daemon sent none. */
  readonly documentLoop?: FeatureSnapshotData | null;
}

const ACTIVE_STATES: readonly string[] = ['starting', 'running', 'stopping'];
/** Task statuses that end a task's life; it asks nothing of the operator. */
const RETIRED = ['closed', 'superseded'];

export function isActive(launch: Launch): boolean {
  return ACTIVE_STATES.includes(launch.state);
}

export function isRetired(task: Task): boolean {
  return task.closure !== null || RETIRED.includes(task.status);
}

/** The first difference that is not zero, so a comparator can chain keys. */
export function firstDifference(...differences: number[]): number {
  return differences.find((difference) => difference !== 0) ?? 0;
}

function newestFirst(a: Launch, b: Launch): number {
  return firstDifference(Date.parse(b.startedAt) - Date.parse(a.startedAt), b.id.localeCompare(a.id));
}

/** Every launch of the project, the newest first. */
export function newestLaunches(view: Pick<ProjectView, 'launches'>): Launch[] {
  return view.launches.toSorted(newestFirst);
}

/** The launches that work now, the newest first. */
export function activeLaunchesOf(view: Pick<ProjectView, 'launches'>): Launch[] {
  return newestLaunches(view).filter(isActive);
}

export function launchesOf(view: ProjectView, taskId: string): Launch[] {
  return view.launches.filter((launch) => launch.task === taskId).toSorted(newestFirst);
}

/** The launch that is working on the task now, if any. */
export function activeLaunchOf(view: ProjectView, taskId: string): Launch | undefined {
  return launchesOf(view, taskId).find(isActive);
}

/** A finished launch whose worker completed and recorded a run: what `task apply` takes. */
export function appliableLaunchOf(view: ProjectView, taskId: string): Launch | undefined {
  const latest = launchesOf(view, taskId)[0];
  if (latest?.state !== 'finished' || latest.outcome !== 'completed' || latest.runId === null) {
    return undefined;
  }
  // A run that was sent back (a revision verdict recorded after it finished) is spent: the next run replaces it.
  const review = view.tasks.find((task) => task.id === taskId)?.review;
  return review?.verdict === 'revision' && Date.parse(review.reviewedAt) >= Date.parse(latest.finishedAt ?? latest.startedAt) ? undefined : latest;
}

/** The model a worker is configured with; null when the project config did not say. */
export function modelOf(view: Pick<ProjectView, 'workers'>, worker: string | null): string | null {
  return worker !== null && Object.hasOwn(view.workers, worker) ? (view.workers[worker]?.model ?? null) : null;
}

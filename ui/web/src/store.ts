import type { TaskReviewData } from '../../src/api/review-contract.js';
import type { ProjectSnapshotData, ProjectSummary, RunCompleteData, RunInfoData, RunProblemData, TaskDetailData } from '../../src/api/contract.js';
import type { Failure } from './api.js';
import type { EventRow, RunCounts } from './run-rows.js';
import { NO_COUNTS } from './run-rows.js';
import type { Route } from './routes.js';

export type Connection = 'idle' | 'live' | 'reconnecting' | 'offline';

/**
 * `connecting` before the first answer, `reconnecting` while the browser retries by itself,
 * `disconnected` when it gave up (offer a reconnect), `complete` after the final event,
 * `gone` when the run cannot be read at all (`streamError` says why).
 */
export type RunStreamStatus = 'connecting' | 'live' | 'reconnecting' | 'disconnected' | 'complete' | 'gone';

/** The open run: facts from the run folder, and the rows of the events as they arrive. */
export interface RunState {
  /** `projectId/runId`; null when no run is open. */
  key: string | null;
  info: RunInfoData | null;
  infoError: Failure | null;
  /** The newest rows, oldest first; the oldest are dropped past a bound, and `dropped` counts them. */
  rows: EventRow[];
  dropped: number;
  counts: RunCounts;
  /** Index of the last event received, where a new stream resumes. */
  lastIndex: number;
  stream: RunStreamStatus;
  complete: RunCompleteData | null;
  /** The daemon could not read the events for a while, but the stream goes on. */
  problem: RunProblemData | null;
  streamError: Failure | null;
  /** Counts rows added, so the view knows what is new. */
  version: number;
}

export function emptyRun(key: string | null): RunState {
  return { key, info: null, infoError: null, rows: [], dropped: 0, counts: NO_COUNTS, lastIndex: 0, stream: 'connecting', complete: null, problem: null, streamError: null, version: 0 };
}

export function runKey(projectId: string, runId: string): string {
  return `${projectId}/${runId}`;
}

export interface State {
  /** null until the first answer of `/api/session`. */
  authed: boolean | null;
  route: Route;
  projects: readonly ProjectSummary[] | null;
  projectsError: Failure | null;
  /** The newest snapshot of each available project, for the project list. */
  snapshots: ReadonlyMap<string, ProjectSnapshotData>;
  /** The open project. */
  snapshot: ProjectSnapshotData | null;
  snapshotError: Failure | null;
  /** The open task, read with its files; `detailFor` says which. */
  detail: TaskDetailData | null;
  detailFor: string | null;
  detailError: Failure | null;
  /** The review loop of the open task (#246); `reviewFor` says which. */
  review: TaskReviewData | null;
  reviewFor: string | null;
  reviewError: Failure | null;
  connection: Connection;
  /** When the daemon this page was loaded from started, once known. */
  daemonStart: string | null;
  /** True when the daemon was started again since: its pages may be newer than this one. */
  daemonRestarted: boolean;
  run: RunState;
}

export const state: State = {
  authed: null,
  route: { name: 'projects' },
  projects: null,
  projectsError: null,
  snapshots: new Map(),
  snapshot: null,
  snapshotError: null,
  detail: null,
  detailFor: null,
  detailError: null,
  review: null,
  reviewFor: null,
  reviewError: null,
  connection: 'idle',
  daemonStart: null,
  daemonRestarted: false,
  run: emptyRun(null),
};

const listeners = new Set<() => void>();

export function subscribe(listener: () => void): void {
  listeners.add(listener);
}

export function notify(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function detailKey(projectId: string, taskId: string): string {
  return `${projectId}/${taskId}`;
}

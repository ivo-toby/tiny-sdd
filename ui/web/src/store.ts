import type { ProjectSnapshotData, ProjectSummary, TaskDetailData } from '../../src/api/contract.js';
import type { Failure } from './api.js';
import type { Route } from './routes.js';

export type Connection = 'idle' | 'live' | 'reconnecting' | 'offline';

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
  connection: Connection;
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
  connection: 'idle',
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

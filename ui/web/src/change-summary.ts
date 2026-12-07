import type { DiffRunData } from '../../src/diff/contract.js';
import { getRunOrTaskDiff } from './diff/api.js';
import type { ChangeSummary } from './facts-model.js';
import { notify } from './store.js';

/** The size of a change, per run: read once from the changes route, and read again only when the run is asked for after a failure. */
const known = new Map<string, ChangeSummary | null>();
const asked = new Set<string>();

/** Files, lines and whether every file is inside the agreed paths; null when the diff cannot be shown. */
export function summarize(data: DiffRunData): ChangeSummary | null {
  if (data.set === null || data.unavailable !== null) {
    return null;
  }
  const files = data.set.files;
  return {
    files: files.length + data.set.omittedFiles,
    added: data.set.added,
    removed: data.set.removed,
    outside: files.filter((file) => file.scope === 'outside').map((file) => file.path),
    unknownScope: files.some((file) => file.scope === 'unknown'),
  };
}

function slot(projectId: string, runId: string): string {
  return `${projectId}|${runId}`;
}

/** What is known of a run's change now; null while it is read, or when it cannot be. */
export function changeOf(projectId: string, runId: string | null): ChangeSummary | null {
  return runId === null ? null : (known.get(slot(projectId, runId)) ?? null);
}

/** Starts reading the change of a run, once; the page redraws when it arrives. */
export function ensureChange(projectId: string, runId: string | null): void {
  if (runId === null || asked.has(slot(projectId, runId))) {
    return;
  }
  asked.add(slot(projectId, runId));
  void getRunOrTaskDiff(projectId, { kind: 'run', id: runId }, 'task').then((reply) => {
    known.set(slot(projectId, runId), reply.ok ? summarize(reply.data) : null);
    notify();
  });
}

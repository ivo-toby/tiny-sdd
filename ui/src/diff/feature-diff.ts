import { isRunId } from '../tinysdd/client.js';
import type { Task } from '../tinysdd/types.js';
import { ok, type Result } from '../result.js';
import type { DiffFeatureData, DiffGroup, DiffSkippedTask } from './contract.js';
import { diffOfRun } from './run-diff.js';

const MAX_GROUPS = 100;

/** The run whose change a task stands for: the applied one, else the one an accepting review recorded. */
export function runOfTask(task: Task): string | null {
  const applied = task.applied?.runId;
  if (applied !== undefined) {
    return applied;
  }
  return task.review?.verdict === 'accepted' ? (task.review.appliedFromRun?.runId ?? null) : null;
}

function overlapsOf(groups: readonly DiffGroup[]): string[] {
  const seen = new Map<string, number>();
  for (const group of groups) {
    for (const file of group.data.set?.files ?? []) {
      seen.set(file.path, (seen.get(file.path) ?? 0) + 1);
    }
  }
  return [...seen].filter(([, count]) => count > 1).map(([path]) => path).sort();
}

function sum(groups: readonly DiffGroup[], pick: (file: { readonly added: number | null; readonly removed: number | null }) => number | null): number {
  return groups.reduce((total, group) => total + (group.data.set?.files ?? []).reduce((inner, file) => inner + (pick(file) ?? 0), 0), 0);
}

/** One group per task of the feature that has an applied or accepted run, in dependency order, each with its whole-task change. */
export async function diffOfFeature(projectPath: string, feature: string, tasks: readonly Task[]): Promise<Result<DiffFeatureData>> {
  const groups: DiffGroup[] = [];
  const skipped: DiffSkippedTask[] = [];
  const ordered = [...tasks].filter((task) => task.feature === feature).sort((a, b) => a.order - b.order);
  for (const task of ordered) {
    const runId = runOfTask(task);
    if (runId === null || !isRunId(runId)) {
      skipped.push({ taskId: task.id, reason: task.closure === null ? 'No applied or accepted run yet.' : `The task is ${task.closure.kind}.` });
    } else if (groups.length >= MAX_GROUPS) {
      skipped.push({ taskId: task.id, reason: `Only the first ${String(MAX_GROUPS)} tasks are shown.` });
    } else {
      const data = await diffOfRun(projectPath, runId, 'task');
      if (data.ok) {
        groups.push({ taskId: task.id, title: task.title, data: data.value });
      } else {
        skipped.push({ taskId: task.id, reason: `Run ${runId} cannot be shown: ${data.error.message}` });
      }
    }
  }
  const fileCount = groups.reduce((total, group) => total + (group.data.set?.files.length ?? 0) + (group.data.set?.omittedFiles ?? 0), 0);
  return ok({ feature, groups, skipped, overlaps: overlapsOf(groups), added: sum(groups, (file) => file.added), removed: sum(groups, (file) => file.removed), fileCount });
}

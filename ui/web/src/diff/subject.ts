import type { Task } from '../../../src/api/contract.js';

/** The run whose change a task stands for: the applied one, else the one an accepting review recorded. */
export function runOfTask(task: Task): string | null {
  if (task.applied !== null) {
    return task.applied.runId;
  }
  return task.review?.verdict === 'accepted' ? (task.review.appliedFromRun?.runId ?? null) : null;
}

/** Features that have at least one task with a run to show, in the order of their first task. */
export function featuresWithChanges(tasks: readonly Task[]): string[] {
  const names: string[] = [];
  for (const task of tasks) {
    if (task.feature !== null && runOfTask(task) !== null && !names.includes(task.feature)) {
      names.push(task.feature);
    }
  }
  return names;
}

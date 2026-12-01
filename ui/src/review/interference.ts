import type { ProjectSnapshot } from '../tinysdd/snapshot.js';
import { isActive, isRetired } from '../tinysdd/launch-state.js';
import type { Task } from '../tinysdd/types.js';
import type { Reason, StoredLoop } from './store.js';

const TOOK_OVER = 'OPERATOR_TOOK_OVER';
/** In these states the loop itself is about to change the task, so a change is expected. */
const OWN_REVIEW_STATES = ['recording', 'accepting'];
const OWN_APPLY_STATES = ['applying', 'accepting'];

function reasonOf(code: string, message: string): Reason {
  return { code, message };
}

/** A review that is not the one the loop last saw, and not one the loop is recording itself. */
function foreignReview(loop: StoredLoop, task: Task): boolean {
  if ((task.review?.reviewedAt ?? null) === loop.lastSeenReviewAt) {
    return false;
  }
  return !(OWN_REVIEW_STATES.includes(loop.state) && task.review?.by === loop.label);
}

function taskChange(loop: StoredLoop, task: Task): Reason | undefined {
  const own = (states: readonly string[]): boolean => states.includes(loop.state);
  if (isRetired(task)) {
    return reasonOf('TASK_CLOSED', `Task ${loop.taskId} was ${task.status}, so the loop let go of it.`);
  }
  if (task.applied !== null && !own(OWN_APPLY_STATES)) {
    return reasonOf(TOOK_OVER, `Run ${task.applied.runId} of task ${loop.taskId} was applied outside the loop, so the loop let go of it.`);
  }
  if (foreignReview(loop, task)) {
    return reasonOf(TOOK_OVER, `A review of task ${loop.taskId} was recorded outside the loop, so the loop let go of it.`);
  }
  return !own(OWN_APPLY_STATES) && task.status !== 'ready' ? reasonOf('TASK_NOT_READY', `Task ${loop.taskId} is ${task.status}, not ready, so the loop let go of it. The reason is in the task's status.`) : undefined;
}

/**
 * Whether the task moved on without the loop: closed, applied, reviewed or restarted by someone else, or no longer ready.
 * A manual action of the operator takes the task out of the loop, and so does a command in a terminal.
 */
export function interference(loop: StoredLoop, snapshot: ProjectSnapshot): Reason | undefined {
  const task = snapshot.tasks.find((item) => item.id === loop.taskId);
  if (task === undefined) {
    return reasonOf('TASK_GONE', `Task ${loop.taskId} is no longer in the project, so the loop let go of it.`);
  }
  const changed = taskChange(loop, task);
  if (changed !== undefined) {
    return changed;
  }
  const foreign = snapshot.launches.find((launch) => launch.task === loop.taskId && isActive(launch) && launch.id !== loop.launchId);
  return loop.state === 'reviewing' && foreign !== undefined ? reasonOf(TOOK_OVER, `A worker was started for task ${loop.taskId} while it was in review, so the loop let go of it.`) : undefined;
}

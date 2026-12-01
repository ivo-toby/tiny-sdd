import type { Launch, Task } from './types.js';

const ACTIVE_STATES: readonly string[] = ['starting', 'running', 'stopping'];
const RETIRED = ['closed', 'superseded'];

/** A launch whose worker still works (or is being started or stopped). */
export function isActive(launch: Launch): boolean {
  return ACTIVE_STATES.includes(launch.state);
}

export function isRetired(task: Task): boolean {
  return task.closure !== null || RETIRED.includes(task.status);
}

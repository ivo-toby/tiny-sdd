import type { ActionData } from '../api/contract.js';
import { fail, isRecord, ok, type Result } from '../result.js';
import type { ActionContext } from './action-args.js';

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

/** The warnings `worker start` prints, at the top and inside `preflight`. */
function startWarnings(data: Record<string, unknown>): string[] {
  const preflight = isRecord(data['preflight']) ? data['preflight']['warnings'] : undefined;
  return [...new Set([...strings(data['warnings']), ...strings(preflight)])];
}

/** `worker start` answers with the launch it created; without an id there is nothing to follow. */
export function parseStart(data: unknown, context: ActionContext): Result<ActionData> {
  const id = isRecord(data) ? data['id'] : undefined;
  if (!isRecord(data) || typeof id !== 'string') {
    return fail('TINYSDD_INVALID_OUTPUT', 'Unexpected tinysdd output: worker start printed no launch id.');
  }
  return ok({ action: context.action, taskId: context.taskId, launchId: id, warnings: startWarnings(data) });
}

/** The other actions print their record; the page only needs to know they were accepted. */
export function parseDone(data: unknown, context: ActionContext): Result<ActionData> {
  if (!isRecord(data)) {
    return fail('TINYSDD_INVALID_OUTPUT', 'Unexpected tinysdd output: data is not an object.');
  }
  return ok({ action: context.action, taskId: context.taskId, launchId: context.launchId, warnings: [] });
}

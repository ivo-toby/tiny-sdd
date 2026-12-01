import type { DiffSubject } from './diff/paths.js';
import { parseChangesRoute } from './diff/paths.js';

export type Route =
  | { readonly name: 'projects' }
  | { readonly name: 'project'; readonly projectId: string }
  | { readonly name: 'task'; readonly projectId: string; readonly taskId: string }
  | { readonly name: 'run'; readonly projectId: string; readonly runId: string }
  | { readonly name: 'conversation'; readonly projectId: string; readonly conversationId: string }
  | { readonly name: 'changes'; readonly projectId: string; readonly subject: DiffSubject }
  | { readonly name: 'add' }
  | { readonly name: 'repair'; readonly projectId: string }
  | { readonly name: 'not-found' };

function decode(segment: string): string | undefined {
  try {
    return decodeURIComponent(segment);
  } catch {
    return undefined;
  }
}

const PROJECT_PARTS = 2;
const REPAIR_PARTS = 3;
const NOT_FOUND: Route = { name: 'not-found' };

function parseProjectRoute(projectId: string, rest: readonly (string | undefined)[]): Route {
  const changes = parseChangesRoute(projectId, rest);
  if (changes !== undefined) {
    return changes;
  }
  const [marker, taskId, ...extra] = rest;
  if (rest.length === 0) {
    return { name: 'project', projectId };
  }
  if (rest.length === REPAIR_PARTS - PROJECT_PARTS && marker === 'repair') {
    return { name: 'repair', projectId };
  }
  if (taskId === undefined || extra.length > 0) {
    return NOT_FOUND;
  }
  if (marker === 't') {
    return { name: 'task', projectId, taskId };
  }
  if (marker === 'c') {
    return { name: 'conversation', projectId, conversationId: taskId };
  }
  return marker === 'r' ? { name: 'run', projectId, runId: taskId } : NOT_FOUND;
}

/** `/`, `/add`, `/p/:projectId`, `/p/:projectId/repair`, `/p/:projectId/t/:taskId`, `/p/:projectId/r/:runId`, `/p/:projectId/c/:conversationId`, and `/p/:projectId/(r|t|f)/:id/changes`. */
export function parseRoute(pathname: string): Route {
  const parts = pathname.split('/').filter((part) => part !== '').map(decode);
  const [first, projectId, ...rest] = parts;
  if (parts.length === 0) {
    return { name: 'projects' };
  }
  if (first === 'add') {
    return parts.length === 1 ? { name: 'add' } : NOT_FOUND;
  }
  return first === 'p' && projectId !== undefined ? parseProjectRoute(projectId, rest) : NOT_FOUND;
}

export function projectPath(projectId: string): string {
  return `/p/${encodeURIComponent(projectId)}`;
}

export const ADD_PATH = '/add';

export function repairPath(projectId: string): string {
  return `${projectPath(projectId)}/repair`;
}

export function taskPath(projectId: string, taskId: string): string {
  return `${projectPath(projectId)}/t/${encodeURIComponent(taskId)}`;
}

export function runPath(projectId: string, runId: string): string {
  return `${projectPath(projectId)}/r/${encodeURIComponent(runId)}`;
}

export function conversationPath(projectId: string, conversationId: string): string {
  return `${projectPath(projectId)}/c/${encodeURIComponent(conversationId)}`;
}

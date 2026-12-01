const TASK_PARTS = 4;

export type Route =
  | { readonly name: 'projects' }
  | { readonly name: 'project'; readonly projectId: string }
  | { readonly name: 'task'; readonly projectId: string; readonly taskId: string }
  | { readonly name: 'run'; readonly projectId: string; readonly runId: string }
  | { readonly name: 'not-found' };

function decode(segment: string): string | undefined {
  try {
    return decodeURIComponent(segment);
  } catch {
    return undefined;
  }
}

/** `/`, `/p/:projectId`, `/p/:projectId/t/:taskId`, `/p/:projectId/r/:runId`. */
export function parseRoute(pathname: string): Route {
  const parts = pathname.split('/').filter((part) => part !== '').map(decode);
  const [first, projectId, marker, taskId, ...rest] = parts;
  if (parts.length === 0) {
    return { name: 'projects' };
  }
  if (first !== 'p' || projectId === undefined || rest.length > 0) {
    return { name: 'not-found' };
  }
  if (parts.length === 2) {
    return { name: 'project', projectId };
  }
  if (taskId === undefined || parts.length !== TASK_PARTS) {
    return { name: 'not-found' };
  }
  if (marker === 't') {
    return { name: 'task', projectId, taskId };
  }
  return marker === 'r' ? { name: 'run', projectId, runId: taskId } : { name: 'not-found' };
}

export function projectPath(projectId: string): string {
  return `/p/${encodeURIComponent(projectId)}`;
}

export function taskPath(projectId: string, taskId: string): string {
  return `${projectPath(projectId)}/t/${encodeURIComponent(taskId)}`;
}

export function runPath(projectId: string, runId: string): string {
  return `${projectPath(projectId)}/r/${encodeURIComponent(runId)}`;
}

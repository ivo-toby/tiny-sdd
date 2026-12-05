import type { DiffSubject } from './diff/paths.js';
import { parseChangesRoute } from './diff/paths.js';

/** The views of a project, in the order of its navigation; `inbox` is the start. */
export const PROJECT_VIEWS = ['inbox', 'tasks', 'runs', 'conversations', 'changes', 'usage', 'settings'] as const;
export type ProjectViewName = (typeof PROJECT_VIEWS)[number];

export type Route =
  | { readonly name: 'projects' }
  | { readonly name: 'project'; readonly projectId: string; readonly view: ProjectViewName }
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

function isViewName(value: string | undefined): value is ProjectViewName {
  return PROJECT_VIEWS.some((view) => view === value);
}

/** `/p/:projectId` and `/p/:projectId/<view>` or `/repair`. */
function parseShort(projectId: string, rest: readonly (string | undefined)[]): Route | undefined {
  const [marker] = rest;
  if (rest.length === 0) {
    return { name: 'project', projectId, view: 'inbox' };
  }
  if (rest.length !== REPAIR_PARTS - PROJECT_PARTS) {
    return undefined;
  }
  if (isViewName(marker)) {
    return { name: 'project', projectId, view: marker };
  }
  return marker === 'repair' ? { name: 'repair', projectId } : undefined;
}

function parseProjectRoute(projectId: string, rest: readonly (string | undefined)[]): Route {
  const known = parseChangesRoute(projectId, rest) ?? parseShort(projectId, rest);
  if (known !== undefined) {
    return known;
  }
  const [marker, taskId, ...extra] = rest;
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

/** `/`, `/add`, `/p/:projectId` (the inbox), `/p/:projectId/(inbox|tasks|runs|conversations|changes|usage|settings)`, `/p/:projectId/repair`, `/p/:projectId/t/:taskId`, `/p/:projectId/r/:runId`, `/p/:projectId/c/:conversationId`, and `/p/:projectId/(r|t|f)/:id/changes`. */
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

/** The address of a view of a project; the inbox is the project's own address. */
export function viewPath(projectId: string, view: ProjectViewName): string {
  return view === 'inbox' ? projectPath(projectId) : `${projectPath(projectId)}/${view}`;
}

/** The project a route belongs to when it shows the project's shell (navigation and status line); null elsewhere. */
export function shellProjectId(route: Route): string | null {
  switch (route.name) {
    case 'project':
    case 'task':
    case 'run':
    case 'conversation':
    case 'changes':
      return route.projectId;
    case 'projects':
    case 'add':
    case 'repair':
    case 'not-found':
      return null;
  }
}

/** The navigation entry a route belongs to. */
export function viewOfRoute(route: Route): ProjectViewName | null {
  switch (route.name) {
    case 'project':
      return route.view;
    case 'task':
      return 'tasks';
    case 'run':
      return 'runs';
    case 'conversation':
      return 'conversations';
    case 'changes':
      return 'changes';
    case 'projects':
    case 'add':
    case 'repair':
    case 'not-found':
      return null;
  }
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

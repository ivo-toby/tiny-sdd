import { el, mono } from '../dom.js';
import { changes } from '../diff/store.js';
import { projectPath, runPath, taskPath, viewPath } from '../routes.js';
import type { State } from '../store.js';
import { launchOf } from './run-header.js';

export interface Crumb {
  readonly text: string;
  /** Null for the page the operator is on. */
  readonly href: string | null;
  readonly code?: boolean;
}

export function projectName(state: State, projectId: string): string {
  const known = state.snapshot?.id === projectId ? state.snapshot.name : state.projects?.find((project) => project.id === projectId)?.name;
  return known ?? projectId;
}

function runCrumbs(state: State, projectId: string, runId: string): Crumb[] {
  const taskId = state.run.info?.taskId ?? launchOf(state, runId)?.task ?? null;
  const task: Crumb[] = taskId === null ? [] : [{ text: taskId, href: taskPath(projectId, taskId), code: true }];
  return [{ text: projectName(state, projectId), href: projectPath(projectId) }, ...task, { text: runId, href: null, code: true }];
}

function changesCrumbs(state: State, route: Extract<State['route'], { name: 'changes' }>): Crumb[] {
  const { projectId, subject } = route;
  const project: Crumb = { text: projectName(state, projectId), href: projectPath(projectId) };
  const here: Crumb = { text: 'Changes', href: null };
  if (subject.kind === 'feature') {
    return [project, { text: `Feature ${subject.id}`, href: viewPath(projectId, 'changes') }, here];
  }
  if (subject.kind === 'task') {
    return [project, { text: subject.id, href: taskPath(projectId, subject.id), code: true }, here];
  }
  const taskId = changes.run?.taskId ?? launchOf(state, subject.id)?.task ?? null;
  const task: Crumb[] = taskId === null ? [] : [{ text: taskId, href: taskPath(projectId, taskId), code: true }];
  return [project, ...task, { text: subject.id, href: runPath(projectId, subject.id), code: true }, here];
}

/** Where the operator is, from the project down (the brand before it is the link to the project list); every part but the last is a link. */
export function crumbsOf(state: State): Crumb[] {
  const { route } = state;
  switch (route.name) {
    case 'task':
      return [{ text: projectName(state, route.projectId), href: projectPath(route.projectId) }, { text: 'tasks', href: viewPath(route.projectId, 'tasks') }, { text: route.taskId, href: null, code: true }];
    case 'run':
      return runCrumbs(state, route.projectId, route.runId);
    case 'changes':
      return changesCrumbs(state, route);
    case 'add':
      return [{ text: 'Add project', href: null }];
    case 'repair':
      return [{ text: projectName(state, route.projectId), href: projectPath(route.projectId) }, { text: 'Repair', href: null }];
    case 'conversation':
      return [{ text: projectName(state, route.projectId), href: projectPath(route.projectId) }, { text: 'conversations', href: viewPath(route.projectId, 'conversations') }, { text: 'Conversation', href: null }];
    case 'project':
      return [{ text: projectName(state, route.projectId), href: projectPath(route.projectId) }, { text: route.view, href: null }];
    case 'projects':
    case 'not-found':
      return [];
  }
}

function crumbNode(crumb: Crumb): HTMLElement {
  const label: Node | string = crumb.code === true ? mono(crumb.text) : crumb.text;
  return crumb.href === null ? el('li', { 'aria-current': 'page' }, label) : el('li', {}, el('a', { href: crumb.href }, label));
}

/** A breadcrumb trail as a landmark. */
export function breadcrumbNav(crumbs: readonly Crumb[]): HTMLElement {
  return el('nav', { class: 'breadcrumb', 'aria-label': 'Breadcrumb' }, el('ol', {}, ...crumbs.map(crumbNode)));
}

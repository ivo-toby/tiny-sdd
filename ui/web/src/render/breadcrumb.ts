import { el, mono } from '../dom.js';
import { projectPath, taskPath } from '../routes.js';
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

const PROJECTS: Crumb = { text: 'Projects', href: '/' };

function runCrumbs(state: State, projectId: string, runId: string): Crumb[] {
  const taskId = state.run.info?.taskId ?? launchOf(state, runId)?.task ?? null;
  const task: Crumb[] = taskId === null ? [] : [{ text: taskId, href: taskPath(projectId, taskId), code: true }];
  return [PROJECTS, { text: projectName(state, projectId), href: projectPath(projectId) }, ...task, { text: runId, href: null, code: true }];
}

/** Where the operator is, from the project list down; every part but the last is a link. */
export function crumbsOf(state: State): Crumb[] {
  const { route } = state;
  switch (route.name) {
    case 'task':
      return [PROJECTS, { text: projectName(state, route.projectId), href: projectPath(route.projectId) }, { text: route.taskId, href: null, code: true }];
    case 'run':
      return runCrumbs(state, route.projectId, route.runId);
    case 'add':
      return [PROJECTS, { text: 'Add project', href: null }];
    case 'repair':
      return [PROJECTS, { text: projectName(state, route.projectId), href: projectPath(route.projectId) }, { text: 'Repair', href: null }];
    case 'conversation':
      return [PROJECTS, { text: projectName(state, route.projectId), href: projectPath(route.projectId) }, { text: 'Conversation', href: null }];
    case 'projects':
    case 'project':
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

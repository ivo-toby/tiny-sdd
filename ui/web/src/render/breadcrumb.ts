import { el, mono } from '../dom.js';
import { changes } from '../diff/store.js';
import { documentPath, projectPath, runPath, taskPath, viewPath } from '../routes.js';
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

/** project / features / feature / document: the feature links to its brief, the first document. */
function documentCrumbs(state: State, route: Extract<State['route'], { name: 'feature-doc' }>): Crumb[] {
  const { projectId, feature, doc } = route;
  return [
    { text: projectName(state, projectId), href: projectPath(projectId) },
    { text: 'features', href: viewPath(projectId, 'features') },
    { text: feature, href: documentPath(projectId, feature, 'brief'), code: true },
    { text: doc, href: null },
  ];
}

const PLAIN_PAGES: Readonly<Partial<Record<State['route']['name'], string>>> = { add: 'Add project', settings: 'Settings' };

type ProjectPage = Extract<State['route'], { name: 'task' | 'repair' | 'conversation' | 'project' }>;

function projectCrumbs(state: State, route: ProjectPage): Crumb[] {
  const project: Crumb = { text: projectName(state, route.projectId), href: projectPath(route.projectId) };
  switch (route.name) {
    case 'task':
      return [project, { text: 'tasks', href: viewPath(route.projectId, 'tasks') }, { text: route.taskId, href: null, code: true }];
    case 'repair':
      return [project, { text: 'Repair', href: null }];
    case 'conversation':
      return [project, { text: 'conversations', href: viewPath(route.projectId, 'conversations') }, { text: 'Conversation', href: null }];
    case 'project':
      return [project, { text: route.view, href: null }];
  }
}

const PROJECT_PAGES: readonly string[] = ['task', 'repair', 'conversation', 'project'];

function isProjectPage(route: State['route']): route is ProjectPage {
  return PROJECT_PAGES.includes(route.name);
}

/** Where the operator is, from the project down (the brand before it is the link to the project list); every part but the last is a link. */
export function crumbsOf(state: State): Crumb[] {
  const { route } = state;
  const plain = PLAIN_PAGES[route.name];
  if (plain !== undefined) {
    return [{ text: plain, href: null }];
  }
  if (route.name === 'run') {
    return runCrumbs(state, route.projectId, route.runId);
  }
  if (route.name === 'changes') {
    return changesCrumbs(state, route);
  }
  if (route.name === 'feature-doc') {
    return documentCrumbs(state, route);
  }
  return isProjectPage(route) ? projectCrumbs(state, route) : [];
}

function crumbNode(crumb: Crumb): HTMLElement {
  const label: Node | string = crumb.code === true ? mono(crumb.text) : crumb.text;
  return crumb.href === null ? el('li', { 'aria-current': 'page' }, label) : el('li', {}, el('a', { href: crumb.href }, label));
}

/** A breadcrumb trail as a landmark. */
export function breadcrumbNav(crumbs: readonly Crumb[]): HTMLElement {
  return el('nav', { class: 'breadcrumb', 'aria-label': 'Breadcrumb' }, el('ol', {}, ...crumbs.map(crumbNode)));
}

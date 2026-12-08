import { el, mono } from '../dom.js';
import { changes } from '../diff/store.js';
import { conversations } from '../conversation-store.js';
import { featureTitle } from '../feature-board.js';
import { STEP_DEFS } from '../feature-steps.js';
import { shownStep } from '../features-controller.js';
import { features } from '../features-store.js';
import { conversationHome, featurePath, projectPath, runPath, taskPath, viewPath, type ProjectViewName } from '../routes.js';
import type { ProjectView } from '../model.js';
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

/** The title of a feature as the page knows it: from the list, else from the snapshot's index, else its id. */
function featureLabel(state: State, projectId: string, id: string): string {
  const listed = features.list.projectId === projectId ? features.list.data?.features.find((item) => item.id === id) : undefined;
  const view: ProjectView | null = state.snapshot?.id === projectId ? state.snapshot : null;
  const indexed = view?.documentLoop?.features.find((item) => item.id === id);
  const known = listed ?? indexed;
  return known === undefined ? id : featureTitle(known);
}

const VIEW_LABEL: Readonly<Partial<Record<ProjectViewName, string>>> = { features: 'Features', inbox: 'Inbox', tasks: 'Work log', runs: 'Runs', usage: 'Usage', settings: 'Settings', conversations: 'Conversations', changes: 'Changes' };

function changesCrumbs(state: State, route: Extract<State['route'], { name: 'changes' }>): Crumb[] {
  const { projectId, subject } = route;
  const project: Crumb = { text: projectName(state, projectId), href: projectPath(projectId) };
  const here: Crumb = { text: 'Changes', href: null };
  if (subject.kind === 'feature') {
    return [project, { text: featureLabel(state, projectId, subject.id), href: featurePath(projectId, subject.id) }, here];
  }
  if (subject.kind === 'task') {
    return [project, { text: subject.id, href: taskPath(projectId, subject.id), code: true }, here];
  }
  const taskId = changes.run?.taskId ?? launchOf(state, subject.id)?.task ?? null;
  const task: Crumb[] = taskId === null ? [] : [{ text: taskId, href: taskPath(projectId, taskId), code: true }];
  return [project, ...task, { text: subject.id, href: runPath(projectId, subject.id), code: true }, here];
}

/** project / features / feature / step: the feature links to its current step. */
function featureCrumbs(state: State, route: Extract<State['route'], { name: 'feature' }>): Crumb[] {
  const { projectId, feature } = route;
  const crumbs: Crumb[] = [{ text: projectName(state, projectId), href: projectPath(projectId) }, { text: 'Features', href: viewPath(projectId, 'features') }];
  const title = featureLabel(state, projectId, feature);
  const step = shownStep(route);
  if (step === null) {
    return [...crumbs, { text: title, href: null }];
  }
  return [...crumbs, { text: title, href: featurePath(projectId, feature) }, { text: STEP_DEFS.find((def) => def.name === step)?.label ?? step, href: null }];
}

const PLAIN_PAGES: Readonly<Partial<Record<State['route']['name'], string>>> = { add: 'Add project', settings: 'Settings' };

type ProjectPage = Extract<State['route'], { name: 'task' | 'repair' | 'conversation' | 'project' | 'idea' | 'loose' }>;

function conversationCrumbs(state: State, route: Extract<State['route'], { name: 'conversation' }>, project: Crumb): Crumb[] {
  const summary = conversations.open.data?.conversation ?? conversations.list.conversations?.find((item) => item.id === route.conversationId);
  const head: Crumb[] = [project, { text: 'Features', href: viewPath(route.projectId, 'features') }];
  if (summary === undefined) {
    return [...head, { text: 'Conversation', href: null }];
  }
  const owner = summary.feature === null ? 'Without a feature' : featureLabel(state, route.projectId, summary.feature);
  return [...head, { text: owner, href: conversationHome(route.projectId, summary) }, { text: 'Conversation', href: null }];
}

function projectCrumbs(state: State, route: ProjectPage): Crumb[] {
  const project: Crumb = { text: projectName(state, route.projectId), href: projectPath(route.projectId) };
  switch (route.name) {
    case 'task':
      return [project, { text: 'Work log', href: viewPath(route.projectId, 'tasks') }, { text: route.taskId, href: null, code: true }];
    case 'repair':
      return [project, { text: 'Repair', href: null }];
    case 'conversation':
      return conversationCrumbs(state, route, project);
    case 'idea':
      return [project, { text: 'Features', href: viewPath(route.projectId, 'features') }, { text: 'An idea', href: null }];
    case 'loose':
      return [project, { text: 'Features', href: viewPath(route.projectId, 'features') }, { text: 'Without a feature', href: null }];
    case 'project':
      return [project, { text: VIEW_LABEL[route.view] ?? route.view, href: null }];
  }
}

const PROJECT_PAGES: readonly string[] = ['task', 'repair', 'conversation', 'project', 'idea', 'loose'];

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
  if (route.name === 'feature') {
    return featureCrumbs(state, route);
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

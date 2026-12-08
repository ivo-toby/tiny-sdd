import type { DiffSubject } from './diff/paths.js';
import { parseChangesRoute } from './diff/paths.js';

/**
 * The views of a project; `features` is the start. `conversations` and `changes` are no longer in the navigation (they live inside a feature,
 * #267) but their addresses keep working.
 */
export const PROJECT_VIEWS = ['features', 'inbox', 'tasks', 'runs', 'usage', 'settings', 'conversations', 'changes'] as const;
export type ProjectViewName = (typeof PROJECT_VIEWS)[number];

/**
 * The six steps of a feature as they are written in an address: the stage names of the CLI. `idea` is the interview, `brief`, `design` and
 * `slices` are the three documents, `build` is the parts being built, `accepted` is done. The page calls them "The idea", "What it does",
 * "How it is built", "The parts", "Building" and "Done" (`feature-steps.ts`).
 */
export const FEATURE_STEPS = ['idea', 'brief', 'design', 'slices', 'build', 'accepted'] as const;
export type FeatureStepName = (typeof FEATURE_STEPS)[number];

export type Route =
  | { readonly name: 'projects' }
  | { readonly name: 'project'; readonly projectId: string; readonly view: ProjectViewName }
  | { readonly name: 'task'; readonly projectId: string; readonly taskId: string }
  | { readonly name: 'run'; readonly projectId: string; readonly runId: string }
  | { readonly name: 'conversation'; readonly projectId: string; readonly conversationId: string }
  | { readonly name: 'changes'; readonly projectId: string; readonly subject: DiffSubject }
  | { readonly name: 'feature'; readonly projectId: string; readonly feature: string; readonly step: FeatureStepName | null }
  | { readonly name: 'idea'; readonly projectId: string; readonly interview: string }
  | { readonly name: 'loose'; readonly projectId: string }
  | { readonly name: 'add' }
  | { readonly name: 'settings' }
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

/** `/p/:projectId` and `/p/:projectId/<view>` or `/repair`, `/without-feature`. */
function parseShort(projectId: string, rest: readonly (string | undefined)[]): Route | undefined {
  const [marker] = rest;
  if (rest.length === 0) {
    return { name: 'project', projectId, view: 'features' };
  }
  if (rest.length !== REPAIR_PARTS - PROJECT_PARTS) {
    return undefined;
  }
  if (isViewName(marker)) {
    return { name: 'project', projectId, view: marker };
  }
  if (marker === 'without-feature') {
    return { name: 'loose', projectId };
  }
  return marker === 'repair' ? { name: 'repair', projectId } : undefined;
}

const FEATURE_PARTS = 2;
const STEP_PARTS = 3;

export function isStepName(value: string | undefined): value is FeatureStepName {
  return FEATURE_STEPS.some((step) => step === value);
}

/** `/p/:projectId/features/:feature` (the current step) and `/p/:projectId/features/:feature/<step>`; `/p/:projectId/ideas/:interview`. */
function parseIdea(projectId: string, rest: readonly (string | undefined)[]): Route {
  const interview = rest[1];
  return rest.length === FEATURE_PARTS && interview !== undefined ? { name: 'idea', projectId, interview } : NOT_FOUND;
}

function parseFeature(projectId: string, rest: readonly (string | undefined)[]): Route | undefined {
  const [marker, feature, step, ...extra] = rest;
  if (marker === 'ideas') {
    return parseIdea(projectId, rest);
  }
  if (marker !== 'features' || rest.length < FEATURE_PARTS) {
    return undefined;
  }
  if (feature === undefined || extra.length > 0 || rest.length > STEP_PARTS) {
    return NOT_FOUND;
  }
  if (rest.length === FEATURE_PARTS) {
    return { name: 'feature', projectId, feature, step: null };
  }
  return isStepName(step) ? { name: 'feature', projectId, feature, step } : NOT_FOUND;
}

function parseProjectRoute(projectId: string, rest: readonly (string | undefined)[]): Route {
  const known = parseChangesRoute(projectId, rest) ?? parseFeature(projectId, rest) ?? parseShort(projectId, rest);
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

/** `/`, `/add`, `/settings` (the daemon settings), `/p/:projectId` (the features), `/p/:projectId/(features|inbox|tasks|runs|usage|settings|conversations|changes)`, `/p/:projectId/features/:feature[/(idea|brief|design|slices|build|accepted)]`, `/p/:projectId/ideas/:interview`, `/p/:projectId/without-feature`, `/p/:projectId/repair`, `/p/:projectId/t/:taskId`, `/p/:projectId/r/:runId`, `/p/:projectId/c/:conversationId`, and `/p/:projectId/(r|t|f)/:id/changes`. */
export function parseRoute(pathname: string): Route {
  const parts = pathname.split('/').filter((part) => part !== '').map(decode);
  const [first, projectId, ...rest] = parts;
  if (parts.length === 0) {
    return { name: 'projects' };
  }
  if (first === 'add' || first === 'settings') {
    return parts.length === 1 ? { name: first } : NOT_FOUND;
  }
  return first === 'p' && projectId !== undefined ? parseProjectRoute(projectId, rest) : NOT_FOUND;
}

export function projectPath(projectId: string): string {
  return `/p/${encodeURIComponent(projectId)}`;
}

/** The address of a view of a project; the features are the project's own address. */
export function viewPath(projectId: string, view: ProjectViewName): string {
  return view === 'features' ? projectPath(projectId) : `${projectPath(projectId)}/${view}`;
}

/** The project a route belongs to when it shows the project's shell (navigation and status line); null elsewhere. */
export function shellProjectId(route: Route): string | null {
  return route.name === 'repair' || !('projectId' in route) ? null : route.projectId;
}

/** A feature owns its conversations, changes and idea; a run belongs to the work log's neighbour, the runs. */
const VIEW_OF_ROUTE: Readonly<Partial<Record<Route['name'], ProjectViewName>>> = { task: 'tasks', run: 'runs', conversation: 'features', changes: 'features', feature: 'features', idea: 'features', loose: 'features' };

/** The navigation entry a route belongs to. */
export function viewOfRoute(route: Route): ProjectViewName | null {
  if (route.name === 'project') {
    return route.view === 'conversations' || route.view === 'changes' ? 'features' : route.view;
  }
  return VIEW_OF_ROUTE[route.name] ?? null;
}

export const ADD_PATH = '/add';
export const SETTINGS_PATH = '/settings';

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

/** A feature at its current step, or at one of its steps. */
export function featurePath(projectId: string, feature: string, step?: FeatureStepName): string {
  const base = `${projectPath(projectId)}/features/${encodeURIComponent(feature)}`;
  return step === undefined ? base : `${base}/${step}`;
}

export function ideaPath(projectId: string, interviewId: string): string {
  return `${projectPath(projectId)}/ideas/${encodeURIComponent(interviewId)}`;
}

/** The page of the tasks, conversations and changes that belong to no feature. */
export function loosePath(projectId: string): string {
  return `${projectPath(projectId)}/without-feature`;
}

/** Where a conversation belongs: the step of the feature it was started from, or the page of what belongs to no feature. */
export function conversationHome(projectId: string, conversation: { readonly feature: string | null; readonly step: FeatureStepName | null } | null | undefined): string {
  if (conversation?.feature === null || conversation?.feature === undefined) {
    return loosePath(projectId);
  }
  return featurePath(projectId, conversation.feature, conversation.step ?? undefined);
}

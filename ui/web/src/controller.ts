import * as api from './api.js';
import { getTaskReview } from './review-api.js';
import type { Failure } from './api.js';
import { actionState } from './action-state.js';
import { coalesced } from './coalesce.js';
import { leaveConversations, syncConversations } from './conversation-controller.js';
import { syncChanges } from './diff/controller.js';
import { openStream, type Stream } from './events.js';
import { enterRun, leaveRun } from './run-controller.js';
import { parseRoute, projectPath, type Route } from './routes.js';
import { detailKey, notify, state } from './store.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

const LIST_REFRESH_MS = 15_000;
const UNAUTHENTICATED = 'UNAUTHENTICATED';

let stream: Stream | undefined;
let streamProject: string | undefined;
let listTimer: number | undefined;

function authLost(): void {
  leaveRun();
  leaveConversations();
  stopStream();
  state.authed = false;
  state.connection = 'idle';
  notify();
}

/** True when the failure was a lost session, which has already switched the page to the login view. */
export function lost(error: Failure): boolean {
  if (error.code === UNAUTHENTICATED) {
    authLost();
    return true;
  }
  return false;
}

function stopStream(): void {
  stream?.close();
  stream = undefined;
  streamProject = undefined;
}

async function loadList(withSnapshots: boolean): Promise<void> {
  const reply = await api.getProjects();
  if (!reply.ok) {
    if (!lost(reply.error)) {
      state.projectsError = reply.error;
      notify();
    }
    return;
  }
  state.projects = reply.data.projects;
  state.projectsError = null;
  if (withSnapshots) {
    const available = reply.data.projects.filter((project) => project.available);
    const replies = await Promise.all(available.map((project) => api.getSnapshot(project.id)));
    const next = new Map<string, NonNullable<typeof state.snapshot>>();
    replies.forEach((snapshot) => {
      if (snapshot.ok) {
        next.set(snapshot.data.id, snapshot.data);
      }
    });
    state.snapshots = next;
  }
  notify();
}

async function loadProject(): Promise<void> {
  const { route } = state;
  if (route.name !== 'project' && route.name !== 'task' && route.name !== 'run') {
    return;
  }
  const reply = await api.getSnapshot(route.projectId);
  if (!isOpen(route.projectId)) {
    return;
  }
  if (reply.ok) {
    state.snapshot = reply.data;
    state.snapshotError = null;
  } else if (!lost(reply.error)) {
    state.snapshotError = reply.error;
  }
  if (route.name === 'task') {
    await Promise.all([loadDetail(route.projectId, route.taskId), loadReview(route.projectId, route.taskId)]);
  }
  notify();
}

function isOpen(projectId: string): boolean {
  return (state.route.name === 'project' || state.route.name === 'task' || state.route.name === 'run') && state.route.projectId === projectId;
}

async function loadDetail(projectId: string, taskId: string): Promise<void> {
  const reply = await api.getTask(projectId, taskId);
  if (state.detailFor !== detailKey(projectId, taskId)) {
    return;
  }
  if (reply.ok) {
    state.detail = reply.data;
    state.detailError = null;
  } else if (!lost(reply.error)) {
    state.detail = null;
    state.detailError = reply.error;
  }
}

async function loadReview(projectId: string, taskId: string): Promise<void> {
  const reply = await getTaskReview(projectId, taskId);
  if (state.reviewFor !== detailKey(projectId, taskId)) {
    return;
  }
  if (reply.ok) {
    state.review = reply.data;
    state.reviewError = null;
  } else if (!lost(reply.error)) {
    state.review = null;
    state.reviewError = reply.error;
  }
}

export const refreshProject = coalesced(loadProject);

function followProject(projectId: string): void {
  if (streamProject === projectId) {
    return;
  }
  stopStream();
  streamProject = projectId;
  state.connection = 'reconnecting';
  stream = openStream(projectId, {
    onChange: refreshProject,
    onState(next) {
      state.connection = next;
      notify();
    },
    onClosed() {
      void api.getSession().then((reply) => {
        if (reply.ok && !reply.data.authenticated) {
          authLost();
        } else {
          state.connection = 'offline';
          notify();
        }
      });
    },
  });
}

function enterProject(route: Extract<Route, { name: 'project' | 'task' | 'run' }>): void {
  const sameProject = state.snapshot?.id === route.projectId;
  if (!sameProject) {
    state.snapshot = null;
    state.snapshotError = null;
    actionState.notice = null;
  }
  const key = route.name === 'task' ? detailKey(route.projectId, route.taskId) : null;
  if (route.name === 'run') {
    enterRun(route.projectId, route.runId, { authLost });
  } else {
    leaveRun();
  }
  if (state.detailFor !== key) {
    state.detail = null;
    state.detailError = null;
    state.detailFor = key;
  }
  if (state.reviewFor !== key) {
    state.review = null;
    state.reviewError = null;
    state.reviewFor = key;
  }
  followProject(route.projectId);
  void loadProject();
}

/** Brings the data in line with a route. */
export function applyRoute(route: Route): void {
  state.route = route;
  window.clearInterval(listTimer);
  listTimer = undefined;
  if (state.authed !== true) {
    leaveConversations();
    notify();
    return;
  }
  void loadList(route.name === 'projects');
  listTimer = window.setInterval(() => void loadList(state.route.name === 'projects'), LIST_REFRESH_MS);
  if (route.name === 'project' || route.name === 'task' || route.name === 'run') {
    enterProject(route);
  } else {
    leaveRun();
    stopStream();
    state.connection = 'idle';
  }
  syncConversations(route, { authLost, navigate });
  syncChanges(route, { authLost });
  notify();
}

export async function start(): Promise<void> {
  const reply = await api.getSession();
  state.authed = reply.ok && reply.data.authenticated;
  applyRoute(parseRoute(window.location.pathname));
}

export async function signIn(key: string): Promise<Failure | null> {
  const reply = await api.login(key);
  if (!reply.ok) {
    return reply.error;
  }
  state.authed = true;
  applyRoute(parseRoute(window.location.pathname));
  return null;
}

export async function signOut(): Promise<void> {
  await api.logout();
  leaveRun();
  stopStream();
  state.authed = false;
  state.projects = null;
  state.snapshot = null;
  state.snapshots = new Map();
  state.connection = 'idle';
  applyRoute(state.route);
}

/** Moves to a path of the page without a reload; the entry remembers where it came from, so the panel's close can step back. */
export function navigate(path: string, replace = false): void {
  if (path !== window.location.pathname) {
    if (replace) {
      window.history.replaceState(window.history.state, '', path);
    } else {
      window.history.pushState({ from: window.location.pathname }, '', path);
    }
  }
  applyRoute(parseRoute(path));
}

function cameFrom(): string | null {
  const entry: unknown = window.history.state;
  return isRecord(entry) && typeof entry['from'] === 'string' ? entry['from'] : null;
}

/**
 * Closes the task panel. When the overview is the previous entry it steps back, so Back and Close agree;
 * otherwise (a deep link) the address is replaced, so Back still leaves the page the way it came.
 */
export function closeTask(): void {
  const { route } = state;
  if (route.name !== 'task') {
    return;
  }
  const overview = projectPath(route.projectId);
  if (cameFrom() === overview) {
    window.history.back();
  } else {
    navigate(overview, true);
  }
}

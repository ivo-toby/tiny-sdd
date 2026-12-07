import * as api from './api.js';
import type { Failure } from './api.js';
import * as settingsApi from './settings-api.js';
import { settings } from './settings-store.js';
import { shellProjectId, type Route } from './routes.js';
import { loadWorkers } from './workers-controller.js';
import type { Scope } from './settings-model.js';
import { notify } from './store.js';

const UNAUTHENTICATED = 'UNAUTHENTICATED';

export interface SettingsHooks {
  /** The session is gone: the controller shows the login view. */
  readonly authLost: () => void;
  /** Reads the open project again, so the status line and the inbox show a saved review setting at once. */
  readonly refreshProject: () => void;
}

let hooks: SettingsHooks | undefined;

/** Reads the open project again, so the status line shows a changed worker at once. */
export function refreshOpenProject(): void {
  hooks?.refreshProject();
}

/** True (after showing the login view) when the session is gone. */
export function sessionLost(error: Failure): boolean {
  if (error.code === UNAUTHENTICATED) {
    hooks?.authLost();
    return true;
  }
  return false;
}

/** The route shows settings: the global page, or the settings view of a project. */
export function settingsProject(route: Route): string | null | undefined {
  if (route.name === 'settings') {
    return null;
  }
  return route.name === 'project' && route.view === 'settings' ? route.projectId : undefined;
}

async function loadGlobal(): Promise<void> {
  const reply = await settingsApi.getSettings();
  if (reply.ok) {
    settings.global = reply.data;
    settings.globalError = null;
    settings.globalVersion += 1;
  } else if (!sessionLost(reply.error)) {
    settings.globalError = reply.error;
  }
  notify();
}

async function loadProject(projectId: string): Promise<void> {
  const reply = await settingsApi.getProjectSettings(projectId);
  if (settingsProject(currentRoute) !== projectId) {
    return;
  }
  if (reply.ok) {
    settings.project = reply.data;
    settings.projectError = null;
    settings.projectVersion += 1;
  } else if (!sessionLost(reply.error)) {
    settings.project = null;
    settings.projectError = reply.error;
  }
  notify();
}

async function loadModels(): Promise<void> {
  if (settings.piLoaded) {
    return;
  }
  settings.piLoaded = true;
  const reply = await api.getPiModels();
  settings.pi = reply.ok ? reply.data : null;
  settings.piReady = true;
  if (!reply.ok) {
    sessionLost(reply.error);
  }
  settings.globalVersion += 1;
  settings.projectVersion += 1;
  notify();
}

let currentRoute: Route = { name: 'projects' };

/** On entering a settings view: Pi's model list once, the global settings, and the project's. A form with unsaved changes keeps what it has. */
export function syncSettings(route: Route, given: SettingsHooks): void {
  hooks = given;
  currentRoute = route;
  const projectId = settingsProject(route);
  if (projectId === undefined) {
    return;
  }
  void loadModels();
  if (!settings.dirty.global || settings.global === null) {
    void loadGlobal();
  }
  if (projectId !== null) {
    if (settings.projectFor !== projectId) {
      settings.projectFor = projectId;
      settings.project = null;
      settings.projectError = null;
      settings.dirty.project = false;
    }
    if (!settings.dirty.project) {
      void loadProject(projectId);
    }
    void loadWorkers(projectId);
  }
}

export type Saved = { readonly ok: true } | { readonly ok: false; readonly error: Failure };

/** Sends the changed fields of one scope. On success the saved answer replaces the stored data and the project is read again. */
export async function saveSettings(scope: Scope, body: object): Promise<Saved> {
  if (scope === 'global') {
    const reply = await settingsApi.putSettings(body);
    if (!reply.ok) {
      return sessionLost(reply.error) ? { ok: false, error: reply.error } : reply;
    }
    settings.global = reply.data;
    settings.globalError = null;
    settings.globalVersion += 1;
  } else {
    const projectId = settings.projectFor;
    if (projectId === null) {
      return { ok: false, error: { code: 'NOT_OPEN', message: 'No project is open.', retryAfter: null } };
    }
    const reply = await settingsApi.putProjectSettings(projectId, body);
    if (!reply.ok) {
      return sessionLost(reply.error) ? { ok: false, error: reply.error } : reply;
    }
    settings.project = reply.data;
    settings.projectError = null;
    settings.projectVersion += 1;
  }
  if (shellProjectId(currentRoute) !== null) {
    hooks?.refreshProject();
  }
  notify();
  return { ok: true };
}

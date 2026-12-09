import type { OpenCodeModelsData, ProfileOptionsData, WorkerChange, WorkersData } from '../../src/api/settings-contract.js';
import type { Failure, Reply } from './api.js';
import { refreshOpenProject, sessionLost } from './settings-controller.js';
import { notify } from './store.js';
import * as workersApi from './workers-api.js';
import { workers } from './workers-store.js';

export type Done<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: Failure };

function take(data: WorkersData): void {
  workers.data = data;
  workers.error = null;
  workers.version += 1;
}

/** Reads the workers of a project; rows with unsaved text keep it (the panel decides), the data behind them is replaced. */
export async function loadWorkers(projectId: string): Promise<void> {
  if (workers.projectId !== projectId) {
    workers.projectId = projectId;
    workers.data = null;
    workers.error = null;
  }
  const reply = await workersApi.getWorkers(projectId);
  if (workers.projectId !== projectId) {
    return;
  }
  if (reply.ok) {
    take(reply.data);
  } else if (!sessionLost(reply.error)) {
    workers.data = null;
    workers.error = reply.error;
  }
  notify();
}

function finish<T>(reply: Reply<T>, data: (value: T) => WorkersData): Done<T> {
  if (!reply.ok) {
    sessionLost(reply.error);
    return { ok: false, error: reply.error };
  }
  take(data(reply.data));
  refreshOpenProject();
  notify();
  return { ok: true, value: reply.data };
}

function noProject(): Done<never> {
  return { ok: false, error: { code: 'NOT_OPEN', message: 'No project is open.', retryAfter: null } };
}

/** Creates or changes one worker; the answer replaces the stored workers. */
export async function saveWorker(name: string, body: object): Promise<Done<WorkerChange>> {
  if (workers.projectId === null) {
    return noProject();
  }
  const done = finish(await workersApi.putWorker(workers.projectId, name, body), (value) => value.workers);
  return done.ok ? { ok: true, value: done.value.change } : done;
}

export async function dropWorker(name: string): Promise<Done<string>> {
  if (workers.projectId === null) {
    return noProject();
  }
  const done = finish(await workersApi.removeWorker(workers.projectId, name), (value) => value.workers);
  return done.ok ? { ok: true, value: done.value.worker } : done;
}

export async function makeDefault(name: string): Promise<Done<string>> {
  if (workers.projectId === null) {
    return noProject();
  }
  const done = finish(await workersApi.chooseDefaultWorker(workers.projectId, name), (value) => value.workers);
  return done.ok ? { ok: true, value: done.value.worker } : done;
}

/** What the CLI would pick for a model; a failure is returned so the row can say the save will decide. */
export async function lookupProfiles(model: string): Promise<Done<ProfileOptionsData>> {
  if (workers.projectId === null) {
    return noProject();
  }
  const reply = await workersApi.getProfileOptions(workers.projectId, model);
  if (!reply.ok) {
    sessionLost(reply.error);
    return { ok: false, error: reply.error };
  }
  return { ok: true, value: reply.data };
}

/** The provider and model names of an OpenCode config file; a failure carries the plain sentence that says why the file cannot be listed. */
export async function lookupOpenCodeModels(path: string): Promise<Done<OpenCodeModelsData>> {
  if (workers.projectId === null) {
    return noProject();
  }
  const reply = await workersApi.getOpenCodeModels(workers.projectId, path);
  if (!reply.ok) {
    sessionLost(reply.error);
    return { ok: false, error: reply.error };
  }
  return { ok: true, value: reply.data };
}

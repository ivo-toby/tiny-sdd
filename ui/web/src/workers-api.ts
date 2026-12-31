import type { OpenCodeModelsData, ProfileCatalogData, ProfileCreatedData, ProfileCreateRequest, ProfileOptionsData, WorkerEditData, WorkerSetData, WorkersData } from '../../src/api/settings-contract.js';
import { call, GET, hasKeys, isRecord, narrow, post, projectUrl, type Reply } from './api.js';

function isWorkers(value: unknown): value is WorkersData {
  return hasKeys(value, ['support', 'defaultWorker', 'workers']) && Array.isArray(value['workers']) && isRecord(value['support']);
}

function isSet(value: unknown): value is WorkerSetData {
  return hasKeys(value, ['change', 'workers']) && isRecord(value['change']) && isWorkers(value['workers']);
}

function isEdit(value: unknown): value is WorkerEditData {
  return hasKeys(value, ['worker', 'workers']) && typeof value['worker'] === 'string' && isWorkers(value['workers']);
}

function isOptions(value: unknown): value is ProfileOptionsData {
  return hasKeys(value, ['model', 'candidates', 'warnings']) && Array.isArray(value['candidates']);
}

function isProfileCatalog(value: unknown): value is ProfileCatalogData {
  return hasKeys(value, ['profiles', 'remote']) && Array.isArray(value['profiles']) && isRecord(value['remote']);
}

function isProfileCreated(value: unknown): value is ProfileCreatedData {
  return hasKeys(value, ['id', 'path', 'catalog']) && typeof value['id'] === 'string' && typeof value['path'] === 'string' && isProfileCatalog(value['catalog']);
}

function isOpenCodeModels(value: unknown): value is OpenCodeModelsData {
  return hasKeys(value, ['providers', 'skipped', 'unavailable']) && Array.isArray(value['providers']);
}

function put(body: object): RequestInit {
  return { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
}

const WHAT = 'the workers';

function workersUrl(projectId: string): string {
  return `${projectUrl(projectId)}/workers`;
}

export async function getWorkers(projectId: string): Promise<Reply<WorkersData>> {
  return narrow(await call(workersUrl(projectId), GET), isWorkers, WHAT);
}

/** Every profile the page can offer: the CLI's local ones plus the repository catalog. */
export async function getProfiles(projectId: string): Promise<Reply<ProfileCatalogData>> {
  return narrow(await call(`${projectUrl(projectId)}/profiles`, GET), isProfileCatalog, 'the profile catalog');
}

/** Creates a local profile with the CLI; the answer carries the refreshed catalog. */
export async function createProfile(projectId: string, request: ProfileCreateRequest): Promise<Reply<ProfileCreatedData>> {
  return narrow(await call(`${projectUrl(projectId)}/profiles`, post(request)), isProfileCreated, 'the created profile');
}

/** What `worker set` would find for a model; only the model is sent. */
export async function getProfileOptions(projectId: string, model: string): Promise<Reply<ProfileOptionsData>> {
  return narrow(await call(`${workersUrl(projectId)}/profiles?model=${encodeURIComponent(model)}`, GET), isOptions, 'the profiles of a model');
}

/** Provider and model names of one OpenCode config file; the daemon sends nothing else of that file. */
export async function getOpenCodeModels(projectId: string, path: string): Promise<Reply<OpenCodeModelsData>> {
  return narrow(await call(`${workersUrl(projectId)}/opencode-models?path=${encodeURIComponent(path)}`, GET), isOpenCodeModels, 'the OpenCode providers');
}

/** Creates or changes a worker; `body` holds only what changed. The CLI may refuse. */
export async function putWorker(projectId: string, name: string, body: object): Promise<Reply<WorkerSetData>> {
  return narrow(await call(`${workersUrl(projectId)}/${encodeURIComponent(name)}`, put(body)), isSet, 'the changed worker');
}

export async function removeWorker(projectId: string, name: string): Promise<Reply<WorkerEditData>> {
  return narrow(await call(`${workersUrl(projectId)}/${encodeURIComponent(name)}/remove`, post({})), isEdit, 'the removed worker');
}

export async function chooseDefaultWorker(projectId: string, name: string): Promise<Reply<WorkerEditData>> {
  return narrow(await call(`${projectUrl(projectId)}/default-worker`, post({ worker: name })), isEdit, 'the default worker');
}

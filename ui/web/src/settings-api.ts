import type { ProjectSettingsData, SettingsData } from '../../src/api/settings-contract.js';
import { call, GET, hasKeys, narrow, projectUrl, type Reply } from './api.js';

function isSettings(value: unknown): value is SettingsData {
  return hasKeys(value, ['host', 'port', 'controller', 'reviewer', 'review', 'defaults', 'apply', 'restartPending']) && Array.isArray(value['restartPending']);
}

function isProjectSettings(value: unknown): value is ProjectSettingsData {
  return hasKeys(value, ['id', 'overrides', 'effective', 'available', 'workers']) && Array.isArray(value['workers']);
}

function put(body: object): RequestInit {
  return { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
}

const GLOBAL = '/api/settings';
const SHAPE = 'the settings';

export async function getSettings(): Promise<Reply<SettingsData>> {
  return narrow(await call(GLOBAL, GET), isSettings, SHAPE);
}

/** Changes the daemon settings; `patch` holds only what changed, `null` removes a key. */
export async function putSettings(patch: object): Promise<Reply<SettingsData>> {
  return narrow(await call(GLOBAL, put(patch)), isSettings, SHAPE);
}

export async function getProjectSettings(projectId: string): Promise<Reply<ProjectSettingsData>> {
  return narrow(await call(`${projectUrl(projectId)}/settings`, GET), isProjectSettings, 'the project settings');
}

export async function putProjectSettings(projectId: string, patch: object): Promise<Reply<ProjectSettingsData>> {
  return narrow(await call(`${projectUrl(projectId)}/settings`, put(patch)), isProjectSettings, 'the project settings');
}

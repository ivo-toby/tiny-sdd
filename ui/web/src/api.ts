import type { ClaudeModelsData } from '../../src/api/claude-contract.js';
import { isRunEventsPage, isRunInfo } from './run-events.js';
import type {
  ActionData,
  Envelope,
  ErrorBody,
  FileSuggestionsData,
  PiModelsData,
  ProjectListData,
  ProjectSnapshotData,
  SessionData,
  TaskDetailData,
  RunEventsPage,
  RunInfoData,
  SetupInitData,
  SetupInspection,
  SetupOptionsData,
  SetupRegisterData,
} from '../../src/api/contract.js';

export interface Failure extends ErrorBody {
  /** Seconds to wait, from `Retry-After`, for a rate limit. */
  readonly retryAfter: number | null;
}

export type Reply<T> = { readonly ok: true; readonly data: T } | { readonly ok: false; readonly error: Failure };

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isErrorBody(value: unknown): value is ErrorBody {
  return isRecord(value) && typeof value['code'] === 'string' && typeof value['message'] === 'string';
}

function isEnvelope(value: unknown): value is Envelope<unknown> {
  if (!isRecord(value)) {
    return false;
  }
  return value['ok'] === true ? 'data' in value : value['ok'] === false && isErrorBody(value['error']);
}

export function hasKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return isRecord(value) && keys.every((key) => key in value);
}

function isSession(value: unknown): value is SessionData {
  return isRecord(value) && typeof value['authenticated'] === 'boolean';
}

function isProjectList(value: unknown): value is ProjectListData {
  return isRecord(value) && Array.isArray(value['projects']);
}

function isSnapshot(value: unknown): value is ProjectSnapshotData {
  return hasKeys(value, ['id', 'tasks', 'launches', 'usage', 'features', 'refreshedAt', 'lastError', 'eventId']) && Array.isArray(value['tasks']) && Array.isArray(value['launches']);
}

const INSPECTION_KEYS = ['path', 'state', 'message', 'code', 'projectId', 'suggestedName'];

function isInspection(value: unknown): value is SetupInspection {
  return hasKeys(value, INSPECTION_KEYS) && typeof value['path'] === 'string' && typeof value['state'] === 'string' && typeof value['message'] === 'string';
}

function isSetupOptions(value: unknown): value is SetupOptionsData {
  return hasKeys(value, ['profiles', 'warnings']) && Array.isArray(value['profiles']) && Array.isArray(value['warnings']);
}

function isPiModels(value: unknown): value is PiModelsData {
  return hasKeys(value, ['providers']) && Array.isArray(value['providers']);
}

function isSetupInit(value: unknown): value is SetupInitData {
  return hasKeys(value, ['configCreated', 'profile', 'inspection']) && isInspection(value['inspection']);
}

function isSetupRegister(value: unknown): value is SetupRegisterData {
  return hasKeys(value, ['project']) && hasKeys(value['project'], ['id', 'name', 'path']);
}

function isActionData(value: unknown): value is ActionData {
  return hasKeys(value, ['action', 'taskId', 'launchId', 'warnings']) && typeof value['action'] === 'string' && Array.isArray(value['warnings']);
}

function isTaskDetail(value: unknown): value is TaskDetailData {
  return hasKeys(value, ['task', 'files']) && isRecord(value['task']);
}

function failure(code: string, message: string, retryAfter: number | null = null, cli?: ErrorBody['cli']): Reply<never> {
  return { ok: false, error: { code, message, retryAfter, ...(cli === undefined ? {} : { cli }) } };
}

function retryAfterOf(response: Response): number | null {
  const seconds = Number(response.headers.get('retry-after'));
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}

async function bodyOf(response: Response): Promise<unknown> {
  try {
    const body: unknown = await response.json();
    return body;
  } catch {
    return undefined;
  }
}

export async function call(path: string, init: RequestInit): Promise<Reply<unknown>> {
  let response: Response;
  try {
    response = await fetch(path, { credentials: 'same-origin', ...init });
  } catch {
    return failure('NETWORK', 'The daemon cannot be reached.');
  }
  const body = await bodyOf(response);
  if (!isEnvelope(body)) {
    return failure('BAD_RESPONSE', `The daemon answered with HTTP ${String(response.status)} and no JSON envelope.`);
  }
  if (body.ok) {
    return { ok: true, data: body.data };
  }
  return failure(body.error.code, body.error.message, retryAfterOf(response), body.error.cli);
}

export function narrow<T>(reply: Reply<unknown>, accept: (value: unknown) => value is T, what: string): Reply<T> {
  if (!reply.ok) {
    return reply;
  }
  return accept(reply.data) ? { ok: true, data: reply.data } : failure('BAD_RESPONSE', `The daemon sent ${what} in a shape this page does not know.`);
}

const THE_SESSION = 'the session';
export const GET: RequestInit = { method: 'GET', headers: { accept: 'application/json' } };

export function post(body: object | undefined): RequestInit {
  return { method: 'POST', headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) };
}

export function projectUrl(projectId: string): string {
  return `/api/projects/${encodeURIComponent(projectId)}`;
}

export async function getSession(): Promise<Reply<SessionData>> {
  return narrow(await call('/api/session', GET), isSession, THE_SESSION);
}

export async function login(key: string): Promise<Reply<SessionData>> {
  return narrow(await call('/api/login', post({ key })), isSession, THE_SESSION);
}

export async function logout(): Promise<Reply<SessionData>> {
  return narrow(await call('/api/logout', post(undefined)), isSession, THE_SESSION);
}

export async function getProjects(): Promise<Reply<ProjectListData>> {
  return narrow(await call('/api/projects', GET), isProjectList, 'the project list');
}

export async function getSnapshot(projectId: string): Promise<Reply<ProjectSnapshotData>> {
  return narrow(await call(projectUrl(projectId), GET), isSnapshot, 'the project snapshot');
}

export async function getTask(projectId: string, taskId: string): Promise<Reply<TaskDetailData>> {
  return narrow(await call(`${projectUrl(projectId)}/tasks/${encodeURIComponent(taskId)}`, GET), isTaskDetail, 'the task');
}

function isFileSuggestions(value: unknown): value is FileSuggestionsData {
  return hasKeys(value, ['files', 'truncated', 'latestReport']) && Array.isArray(value['files']) && value['files'].every((file) => typeof file === 'string');
}

/** Project files whose path contains `query`, the review reports of `taskId` first; the daemon bounds the list. */
export async function getFiles(projectId: string, query: string, taskId: string | null): Promise<Reply<FileSuggestionsData>> {
  const params = new URLSearchParams({ q: query, ...(taskId === null ? {} : { task: taskId }) });
  return narrow(await call(`${projectUrl(projectId)}/files?${params.toString()}`, GET), isFileSuggestions, 'the file list');
}

export function eventsUrl(projectId: string): string {
  return `${projectUrl(projectId)}/events`;
}

function runUrl(projectId: string, runId: string): string {
  return `${projectUrl(projectId)}/runs/${encodeURIComponent(runId)}`;
}

export async function getRunInfo(projectId: string, runId: string): Promise<Reply<RunInfoData>> {
  return narrow(await call(runUrl(projectId, runId), GET), isRunInfo, 'the run');
}

export async function getRunEvents(projectId: string, runId: string, after: number, limit: number): Promise<Reply<RunEventsPage>> {
  return narrow(await call(`${runUrl(projectId, runId)}/events?after=${String(after)}&limit=${String(limit)}`, GET), isRunEventsPage, 'the run events');
}

/** The stream of a run; `lastIndex` is the index of the last event the page has. */
export function runStreamUrl(projectId: string, runId: string, lastIndex: number): string {
  return `${runUrl(projectId, runId)}/stream${lastIndex > 0 ? `?lastEventId=${String(lastIndex)}` : ''}`;
}

export interface InitWorkerChoice {
  readonly name: string;
  readonly provider: string;
  readonly model: string;
  /** Absent when no profile matches the model. */
  readonly profile?: string;
}

/** What the folder is; changes nothing. */
export async function setupInspect(path: string): Promise<Reply<SetupInspection>> {
  return narrow(await call('/api/setup/inspect', post({ path })), isInspection, 'the folder state');
}

export async function setupOptions(path: string): Promise<Reply<SetupOptionsData>> {
  return narrow(await call('/api/setup/options', post({ path })), isSetupOptions, 'the model profiles');
}

function isClaudeModels(value: unknown): value is ClaudeModelsData {
  return hasKeys(value, ['models']) && Array.isArray(value['models']);
}

/** The Claude models this machine's sign-in can use, from Claude Code itself. */
export async function getClaudeModels(): Promise<Reply<ClaudeModelsData>> {
  return narrow(await call('/api/setup/claude-models', GET), isClaudeModels, 'the Claude model list');
}

/** Provider names and model ids of Pi's own list; the daemon sends nothing else of that file. */
export async function getPiModels(): Promise<Reply<PiModelsData>> {
  return narrow(await call('/api/setup/pi-models', GET), isPiModels, 'the Pi model list');
}

/** Makes the folder and/or runs `git init`, each only when asked. */
export async function setupCreate(path: string, what: { readonly createDirectory?: boolean; readonly gitInit?: boolean }): Promise<Reply<SetupInspection>> {
  return narrow(await call('/api/setup/create', post({ path, ...what })), isInspection, 'the folder state');
}

export async function setupInit(path: string, worker: InitWorkerChoice | null): Promise<Reply<SetupInitData>> {
  return narrow(await call('/api/setup/init', post({ path, ...(worker === null ? {} : { worker }) })), isSetupInit, 'the init result');
}

export async function setupRegister(path: string, name: string): Promise<Reply<SetupRegisterData>> {
  return narrow(await call('/api/setup/register', post({ path, name })), isSetupRegister, 'the registered project');
}

/** One state-changing action; `path` is the route under the project (see `ActionPlan`). The CLI decides, the answer says what it said. */
export async function postAction(projectId: string, path: string, body: object): Promise<Reply<ActionData>> {
  return narrow(await call(`${projectUrl(projectId)}/${path}`, post(body)), isActionData, 'the action result');
}

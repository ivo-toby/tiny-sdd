import { fail, isRecord, ok, type Result } from '../result.js';
import type { InitWorker } from '../tinysdd/client.js';
import type { CreateRequest, InitRequest, RegisterRequest } from '../projects/setup.js';

const MAX_TEXT = 300;

function text(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key];
  return typeof value === 'string' && value.trim() !== '' && value.length <= MAX_TEXT && !value.includes('\0') ? value : undefined;
}

function invalid(what: string): Result<never> {
  return fail('INVALID_BODY', what);
}

function bodyOf(raw: unknown): Result<Record<string, unknown>> {
  return isRecord(raw) ? ok(raw) : invalid('Send a JSON object.');
}

/** `{ "path": "/abs/folder" }`. */
export function parsePathBody(raw: unknown): Result<string> {
  const body = bodyOf(raw);
  if (!body.ok) {
    return body;
  }
  const path = text(body.value, 'path');
  return path === undefined ? invalid('Send {"path": "<absolute folder>"}.') : ok(path);
}

/** `{ "path", "createDirectory"?: true, "gitInit"?: true }`; at least one of the two must be true. */
export function parseCreateBody(raw: unknown): Result<CreateRequest> {
  const body = bodyOf(raw);
  if (!body.ok) {
    return body;
  }
  const path = text(body.value, 'path');
  const { createDirectory, gitInit } = body.value;
  const valid = (value: unknown): boolean => value === undefined || typeof value === 'boolean';
  if (path === undefined || !valid(createDirectory) || !valid(gitInit) || (createDirectory !== true && gitInit !== true)) {
    return invalid('Send {"path": "<absolute folder>", "createDirectory": true and/or "gitInit": true}. Nothing is created unless the request says so.');
  }
  return ok({ path, createDirectory: createDirectory === true, gitInit: gitInit === true });
}

/** `{ "path", "name"? }`. */
export function parseRegisterBody(raw: unknown): Result<RegisterRequest> {
  const body = bodyOf(raw);
  if (!body.ok) {
    return body;
  }
  const path = text(body.value, 'path');
  const name = text(body.value, 'name');
  if (path === undefined || (body.value['name'] !== undefined && name === undefined)) {
    return invalid('Send {"path": "<absolute folder>", "name": "<optional name>"}.');
  }
  return ok(name === undefined ? { path } : { path, name: name.trim() });
}

/** A value for a CLI flag: text that cannot be taken for another flag. */
function flagValue(body: Record<string, unknown>, key: string): string | undefined {
  const value = text(body, key);
  return value === undefined || value.startsWith('-') ? undefined : value;
}

function parseWorker(raw: unknown): Result<InitWorker | undefined> {
  if (raw === undefined) {
    return ok(undefined);
  }
  const bad = invalid('"worker" needs "name", "provider", "model" and optionally "profile", none starting with "-".');
  if (!isRecord(raw)) {
    return bad;
  }
  const [name, provider, model] = ['name', 'provider', 'model'].map((key) => flagValue(raw, key));
  const profile = flagValue(raw, 'profile');
  if (name === undefined || provider === undefined || model === undefined || (raw['profile'] !== undefined && profile === undefined)) {
    return bad;
  }
  return ok(profile === undefined ? { name, provider, model } : { name, provider, model, profile });
}

/** `{ "path" | "projectId", "worker"?: { name, provider, model, profile? } }`. */
export function parseInitBody(raw: unknown): Result<InitRequest> {
  const body = bodyOf(raw);
  if (!body.ok) {
    return body;
  }
  const path = text(body.value, 'path');
  const projectId = text(body.value, 'projectId');
  if ((path === undefined) === (projectId === undefined)) {
    return invalid('Send either "path" or "projectId", not both.');
  }
  const worker = parseWorker(body.value['worker']);
  if (!worker.ok) {
    return worker;
  }
  const target = path === undefined ? { projectId: projectId ?? '' } : { path };
  return ok(worker.value === undefined ? { target } : { target, worker: worker.value });
}

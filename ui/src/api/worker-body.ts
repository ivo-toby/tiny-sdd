import { fail, ok, type Result } from '../result.js';
import type { WorkerSetRequest } from '../tinysdd/worker-client.js';
import { boundedText, identifier, objectOf } from './action-body.js';

const MAX_VALUE = 300;
const WORKER_NAME = /^[a-z0-9][a-z0-9_-]*$/u;
const NAME_RULE = 'A worker name uses lowercase letters, digits, hyphens and underscores, and starts with a letter or digit.';

function invalid(what: string): Result<never> {
  return fail('INVALID_BODY', what);
}

/** The worker name of a URL or body: the shape the CLI accepts, so nothing odd reaches it. */
export function workerName(value: unknown): Result<string> {
  const text = typeof value === 'string' ? value : '';
  return WORKER_NAME.test(text) && text.length <= MAX_VALUE ? ok(text) : invalid(NAME_RULE);
}

function textOf(body: Readonly<Record<string, unknown>>, key: string): Result<string | undefined> {
  if (!Object.hasOwn(body, key) || body[key] === undefined) {
    return ok(undefined);
  }
  const text = identifier(boundedText(body[key], MAX_VALUE));
  return text === undefined ? invalid(`"${key}" must be one word without a leading "-", at most ${String(MAX_VALUE)} characters.`) : ok(text);
}

const SET_KEYS = ['provider', 'model', 'profile'] as const;

/** `PUT .../workers/:name`: any of provider, model and profile; at least one. Whether the worker exists is the CLI's to say. */
export function parseWorkerSet(name: string, raw: unknown): Result<WorkerSetRequest> {
  const body = objectOf(raw, SET_KEYS);
  if (!body.ok) {
    return body;
  }
  const request: Record<string, string> = { name };
  for (const key of SET_KEYS) {
    const text = textOf(body.value, key);
    if (!text.ok) {
      return text;
    }
    if (text.value !== undefined) {
      request[key] = text.value;
    }
  }
  return Object.keys(request).length > 1 ? ok(requestOf(request)) : invalid('Send at least one of "provider", "model" and "profile".');
}

function requestOf(values: Readonly<Record<string, string>>): WorkerSetRequest {
  const { provider, model, profile } = values;
  return { name: values['name'] ?? '', ...(provider === undefined ? {} : { provider }), ...(model === undefined ? {} : { model }), ...(profile === undefined ? {} : { profile }) };
}

/** `POST .../default-worker`: `{ "worker": NAME }`. */
export function parseDefaultWorker(raw: unknown): Result<string> {
  const body = objectOf(raw, ['worker']);
  return body.ok ? workerName(body.value['worker']) : body;
}

/** `GET .../workers/profiles?model=ID`. */
export function parseModelQuery(query: URLSearchParams): Result<string> {
  const model = identifier(boundedText(query.get('model') ?? undefined, MAX_VALUE));
  return model === undefined ? fail('INVALID_QUERY', 'Send ?model=ID, one word.') : ok(model);
}

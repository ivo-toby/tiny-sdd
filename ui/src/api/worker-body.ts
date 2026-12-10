import { isAbsolute } from 'node:path';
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

const SET_KEYS = ['type', 'opencodeConfig', 'provider', 'model', 'profile', 'timeoutMs', 'maxToolCalls'] as const;
const WORKER_TYPES = ['pi', 'opencode'] as const;
const MAX_PATH = 1000;
const PATH_RULE = 'The OpenCode config file must be an absolute path, for example /home/you/opencode.json.';

/** An absolute file path of the machine the daemon runs on. Only the shape is checked here; the CLI and the reader decide the rest. */
export function absolutePath(value: unknown): Result<string> {
  const text = boundedText(value, MAX_PATH);
  return text !== undefined && isAbsolute(text) && !/\p{Cc}/u.test(text) ? ok(text) : invalid(PATH_RULE);
}

function pathOf(body: Readonly<Record<string, unknown>>): Result<string | undefined> {
  return body['opencodeConfig'] === undefined ? ok(undefined) : absolutePath(body['opencodeConfig']);
}

function typeOf(body: Readonly<Record<string, unknown>>): Result<WorkerSetRequest['type']> {
  const value = body['type'];
  if (value === undefined) {
    return ok(undefined);
  }
  const type = WORKER_TYPES.find((name) => name === value);
  return type === undefined ? invalid('"type" must be "pi" or "opencode".') : ok(type);
}

const LIMIT_RULE = ' must be a whole number of at least 1, or null to use the default.';

/** A limit of the body: a whole number, or null for `default`. The CLI says what the number may be at most. */
function limitOf(body: Readonly<Record<string, unknown>>, key: 'timeoutMs' | 'maxToolCalls'): Result<number | 'default' | undefined> {
  const value = body[key];
  if (value === undefined) {
    return ok(undefined);
  }
  if (value === null) {
    return ok('default');
  }
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 ? ok(value) : invalid(`"${key}"${LIMIT_RULE}`);
}

type Words = Pick<WorkerSetRequest, 'provider' | 'model' | 'profile'>;

function wordsOf(body: Readonly<Record<string, unknown>>): Result<Words> {
  const [provider, model, profile] = [textOf(body, 'provider'), textOf(body, 'model'), textOf(body, 'profile')];
  for (const text of [provider, model, profile]) {
    if (!text.ok) {
      return text;
    }
  }
  const [p, m, f] = [provider, model, profile].map((text) => (text.ok ? text.value : undefined));
  return ok({ ...(p === undefined ? {} : { provider: p }), ...(m === undefined ? {} : { model: m }), ...(f === undefined ? {} : { profile: f }) });
}

/** The value of a part that is known to be fine. */
function valueOf<T>(part: Result<T>): T | undefined {
  return part.ok ? part.value : undefined;
}

function kindOf(type: WorkerSetRequest['type'], opencodeConfig: string | undefined): Pick<WorkerSetRequest, 'type' | 'opencodeConfig'> {
  return { ...(type === undefined ? {} : { type }), ...(opencodeConfig === undefined ? {} : { opencodeConfig }) };
}

function limitsOfRequest(timeoutMs: number | 'default' | undefined, maxToolCalls: number | 'default' | undefined): Pick<WorkerSetRequest, 'timeoutMs' | 'maxToolCalls'> {
  return { ...(timeoutMs === undefined ? {} : { timeoutMs }), ...(maxToolCalls === undefined ? {} : { maxToolCalls }) };
}

/** `PUT .../workers/:name`: any of type, opencodeConfig, provider, model, profile, timeoutMs and maxToolCalls; at least one. Whether the worker exists is the CLI's to say. */
export function parseWorkerSet(name: string, raw: unknown): Result<WorkerSetRequest> {
  const body = objectOf(raw, SET_KEYS);
  if (!body.ok) {
    return body;
  }
  const parts = { type: typeOf(body.value), path: pathOf(body.value), words: wordsOf(body.value), timeoutMs: limitOf(body.value, 'timeoutMs'), maxToolCalls: limitOf(body.value, 'maxToolCalls') };
  for (const part of Object.values(parts)) {
    if (!part.ok) {
      return part;
    }
  }
  const request: WorkerSetRequest = { name, ...valueOf(parts.words), ...kindOf(valueOf(parts.type), valueOf(parts.path)), ...limitsOfRequest(valueOf(parts.timeoutMs), valueOf(parts.maxToolCalls)) };
  return Object.keys(request).length > 1 ? ok(request) : invalid('Send at least one of "type", "opencodeConfig", "provider", "model", "profile", "timeoutMs" and "maxToolCalls".');
}

/** `POST .../default-worker`: `{ "worker": NAME }`. */
export function parseDefaultWorker(raw: unknown): Result<string> {
  const body = objectOf(raw, ['worker']);
  return body.ok ? workerName(body.value['worker']) : body;
}

/** `GET .../workers/opencode-models?path=ABSOLUTE`. */
export function parsePathQuery(query: URLSearchParams): Result<string> {
  const path = absolutePath(query.get('path') ?? undefined);
  return path.ok ? path : fail('INVALID_QUERY', PATH_RULE);
}

/** `GET .../workers/profiles?model=ID`. */
export function parseModelQuery(query: URLSearchParams): Result<string> {
  const model = identifier(boundedText(query.get('model') ?? undefined, MAX_VALUE));
  return model === undefined ? fail('INVALID_QUERY', 'Send ?model=ID, one word.') : ok(model);
}

import { readFileSync, statSync } from 'node:fs';
import { checkExposure, KNOWN_KEYS, validateConfig, type Config } from '../config.js';
import { describeError, fail, isRecord, ok, type ErrorCode, type Result } from '../result.js';
import { writeFileAtomic } from '../projects/registry.js';
import { mergeSection, withKey } from './merge.js';

type Raw = Record<string, unknown>;
type Field = 'controller' | 'reviewer' | 'review' | 'documentReviewer' | 'projectRoots' | 'host' | 'port';

const FIELDS: readonly Field[] = ['controller', 'reviewer', 'review', 'documentReviewer', 'projectRoots', 'host', 'port'];
const SECTIONS = new Set<string>(['controller', 'reviewer', 'review', 'documentReviewer']);
const FILE_LABEL = 'settings';

/** The loader refuses keys it does not know; a file that carries one (written by another version) is checked without it and written back with it. */
function validateKnown(raw: Raw): Result<Config> {
  return validateConfig(Object.fromEntries(Object.entries(raw).filter(([key]) => KNOWN_KEYS.has(key))), FILE_LABEL);
}
const LABEL_PREFIX = `Invalid config ${FILE_LABEL}: `;
const MODE_MASK = 0o777;
const SECRET_FIELD_HINT = 'The access key is not changed through the settings routes.';

const CODES: Readonly<Record<Field, ErrorCode>> = {
  controller: 'SETTINGS_CONTROLLER_INVALID',
  reviewer: 'SETTINGS_REVIEWER_INVALID',
  review: 'SETTINGS_REVIEW_INVALID',
  documentReviewer: 'SETTINGS_DOCUMENT_REVIEWER_INVALID',
  projectRoots: 'SETTINGS_PROJECT_ROOTS_INVALID',
  host: 'SETTINGS_HOST_INVALID',
  port: 'SETTINGS_PORT_INVALID',
};

function isField(key: string): key is Field {
  return FIELDS.some((field) => field === key);
}

function readRaw(file: string): Result<{ readonly raw: Raw; readonly mode: number }> {
  let text: string;
  let mode: number;
  try {
    text = readFileSync(file, 'utf8');
    mode = statSync(file).mode & MODE_MASK;
  } catch (error) {
    return fail('CONFIG_IO', `Cannot read the daemon config: ${describeError(error)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return fail('CONFIG_INVALID', 'The daemon config is not valid JSON.');
  }
  return isRecord(parsed) ? ok({ raw: parsed, mode }) : fail('CONFIG_INVALID', 'The daemon config must be a JSON object.');
}

function problem(field: Field, message: string): Result<never> {
  return fail(CODES[field], message.startsWith(LABEL_PREFIX) ? message.slice(LABEL_PREFIX.length) : message);
}

/** The config with `field` replaced, checked by the daemon's own loader; the refusal names the field. */
function trial(raw: Raw, field: Field, value: unknown): Result<Raw> {
  const candidate = withKey(raw, field, value);
  const checked = validateKnown(candidate);
  if (!checked.ok) {
    return problem(field, checked.error.message);
  }
  const exposed = field === 'host' ? checkExposure(checked.value, FILE_LABEL) : ok(undefined);
  return exposed.ok ? ok(candidate) : problem(field, exposed.error.message);
}

function nextValue(raw: Raw, field: Field, patch: unknown): Result<unknown> {
  if (!SECTIONS.has(field)) {
    return ok(field === 'projectRoots' && patch === null ? undefined : patch);
  }
  const merged = mergeSection(raw[field], patch);
  return merged instanceof Error ? problem(field, merged.message) : ok(merged);
}

function checkShape(patch: unknown): Result<Record<string, unknown>> {
  if (!isRecord(patch) || Object.keys(patch).length === 0) {
    return fail('INVALID_BODY', `Send an object with at least one of ${FIELDS.join(', ')}.`);
  }
  const unknown = Object.keys(patch).find((key) => !isField(key));
  if (unknown === undefined) {
    return ok(patch);
  }
  const hint = unknown === 'accessKey' ? ` ${SECRET_FIELD_HINT}` : '';
  return fail('SETTINGS_UNKNOWN_FIELD', `"${unknown}" cannot be set here. Settable: ${FIELDS.join(', ')}.${hint}`);
}

/** Field by field over the current JSON; each field is checked by the loader before the next is applied. */
function applyFields(raw: Raw, patch: Record<string, unknown>): Result<Raw> {
  let next = raw;
  for (const field of FIELDS.filter((name) => Object.hasOwn(patch, name))) {
    const value = nextValue(next, field, patch[field]);
    if (!value.ok) {
      return value;
    }
    const tried = trial(next, field, value.value);
    if (!tried.ok) {
      return tried;
    }
    next = tried.value;
  }
  return ok(next);
}

/** The daemon config as saved on disk now, unknown keys ignored. */
export function readSavedConfig(file: string): Result<Config> {
  const read = readRaw(file);
  if (!read.ok) {
    return read;
  }
  const checked = validateKnown(read.value.raw);
  return checked.ok ? checked : fail('CONFIG_INVALID', checked.error.message.replace(LABEL_PREFIX, ''));
}

/** Applies a patch to the config file's JSON: fields the patch does not name, and keys this program does not know, stay as they are. */
export function patchConfigFile(file: string, body: unknown): Result<Config> {
  const patch = checkShape(body);
  if (!patch.ok) {
    return patch;
  }
  const read = readRaw(file);
  if (!read.ok) {
    return read;
  }
  const base = validateKnown(read.value.raw);
  if (!base.ok) {
    return fail('CONFIG_INVALID', `The daemon config on disk is invalid, so nothing was changed: ${base.error.message.replace(LABEL_PREFIX, '')}`);
  }
  const applied = applyFields(read.value.raw, patch.value);
  if (!applied.ok) {
    return applied;
  }
  const checked = validateKnown(applied.value);
  if (!checked.ok) {
    return fail('CONFIG_INVALID', checked.error.message.replace(LABEL_PREFIX, ''));
  }
  try {
    writeFileAtomic(file, `${JSON.stringify(applied.value, null, 2)}\n`, undefined, read.value.mode);
  } catch (error) {
    return fail('CONFIG_IO', `Cannot write the daemon config: ${describeError(error)}`);
  }
  return ok(checked.value);
}

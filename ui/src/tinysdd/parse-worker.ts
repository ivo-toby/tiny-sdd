import { fail, isRecord, ok, type Result } from '../result.js';
import type { LimitSource, ProfileChoice, ProfileState, WorkerChange, WorkerLimit, WorkerLimits, WorkerProfile } from '../api/settings-contract.js';
import { createReader, finish, type Json } from './reader.js';

/** The profile statuses of the CLI that mean a baseline run exists. Anything else, a missing status included, is never called measured. */
const MEASURED = ['baseline', 'tested-improved', 'tested-inconclusive'];

export function stateOfStatus(status: string | null): Exclude<ProfileState, 'absent'> {
  return status !== null && MEASURED.includes(status) ? 'measured' : 'proposed';
}

/** A worker of `config show`, with the profile reference as written in the config. */
export interface ConfiguredWorker {
  readonly name: string;
  readonly type: string;
  readonly provider: string;
  readonly model: string;
  readonly opencodeConfig: string | null;
  readonly profileRef: string | null;
  readonly limits: WorkerLimits;
  readonly source: 'config.json' | 'config.local.json';
}

export interface WorkerConfig {
  readonly defaultWorker: string | null;
  readonly workers: readonly ConfiguredWorker[];
}

function sourceOf(provenance: unknown, name: string): ConfiguredWorker['source'] {
  const entry = isRecord(provenance) ? provenance[name] : undefined;
  return isRecord(entry) && entry['source'] === 'config.local.json' ? 'config.local.json' : 'config.json';
}

const LIMIT_SOURCES: readonly LimitSource[] = ['worker', 'profile', 'default'];

function limitOf(limits: unknown, sources: unknown, key: 'timeoutMs' | 'maxToolCalls'): WorkerLimit {
  const raw = isRecord(limits) ? limits[key] : undefined;
  const source = isRecord(sources) ? sources[key] : undefined;
  return { value: typeof raw === 'number' ? raw : null, source: LIMIT_SOURCES.find((known) => known === source) ?? 'default' };
}

/** The effective limits of a worker and where each comes from. A CLI that does not name the sources (an older one) gets `default` for each. */
function limitsOf(value: Json, provenance: unknown, name: string): WorkerLimits {
  const entry = isRecord(provenance) ? provenance[name] : undefined;
  const sources = isRecord(entry) ? entry['limitSources'] : undefined;
  return { timeoutMs: limitOf(value['limits'], sources, 'timeoutMs'), maxToolCalls: limitOf(value['limits'], sources, 'maxToolCalls') };
}

function workerOf(reader: ReturnType<typeof createReader>, name: string, value: unknown, provenance: unknown): ConfiguredWorker {
  const path = `data.config.workers.${name}`;
  const source = reader.object(value, path);
  return {
    name,
    type: reader.str(source, path, 'type'),
    provider: reader.str(source, path, 'provider'),
    model: reader.str(source, path, 'model'),
    opencodeConfig: reader.optStr(source, path, 'opencodeConfig'),
    profileRef: reader.optStr(source, path, 'profile'),
    limits: limitsOf(source, provenance, name),
    source: sourceOf(provenance, name),
  };
}

/** `config show`: every worker with its type, provider, model and profile reference, and the default worker. */
export function parseWorkerConfig(data: unknown): Result<WorkerConfig> {
  const reader = createReader();
  const root = reader.object(data, 'data');
  const config = reader.object(root['config'], 'data.config');
  const workers = reader.object(config['workers'], 'data.config.workers');
  const provenance = isRecord(root['provenance']) ? root['provenance']['workers'] : undefined;
  return finish(reader, {
    defaultWorker: reader.optStr(config, 'data.config', 'defaultWorker'),
    workers: Object.entries(workers).map(([name, worker]) => workerOf(reader, name, worker, provenance)),
  });
}

/** The flags a command's `--help` text lists: every `--word` of its flag table. */
export function parseFlagHelp(data: unknown): Result<readonly string[]> {
  const help = isRecord(data) ? data['help'] : undefined;
  if (typeof help !== 'string') {
    return fail('TINYSDD_INVALID_OUTPUT', 'Unexpected tinysdd output: --help printed no help text.');
  }
  const flags = help.split('\n').flatMap((line) => {
    const match = /^ {2}(--[a-z][a-z-]*)(?:\s|$)/u.exec(line);
    return match?.[1] === undefined ? [] : [match[1]];
  });
  return ok(flags);
}

/** `config show --worker NAME`: the profile the worker resolves to, with its status; null for a worker without one. */
export function parseSelectedProfile(data: unknown): Result<WorkerProfile | null> {
  const profile = isRecord(data) ? data['profile'] : undefined;
  if (!isRecord(profile)) {
    return ok(null);
  }
  const id = profile['id'];
  if (typeof id !== 'string' || id === '') {
    return fail('TINYSDD_INVALID_OUTPUT', 'Unexpected tinysdd output: data.profile.id must be a string');
  }
  const status = typeof profile['status'] === 'string' ? profile['status'] : null;
  return ok({ id, status, state: stateOfStatus(status) });
}

function choiceOf(raw: unknown): ProfileChoice | undefined {
  if (!isRecord(raw) || raw['conflict'] === true || typeof raw['id'] !== 'string') {
    return undefined;
  }
  const status = typeof raw['status'] === 'string' ? raw['status'] : null;
  const headline = raw['headline'];
  const pass1 = isRecord(headline) && typeof headline['pass1'] === 'number' ? headline['pass1'] : null;
  return { id: raw['id'], status, state: stateOfStatus(status), pass1 };
}

/** `models --route=ID`: the profiles measured on exactly that route that can be selected without error. */
export function parseRouteProfiles(data: unknown): Result<{ readonly candidates: readonly ProfileChoice[]; readonly warnings: readonly string[] }> {
  const profiles = isRecord(data) ? data['profiles'] : undefined;
  if (!Array.isArray(profiles)) {
    return fail('TINYSDD_INVALID_OUTPUT', 'Unexpected tinysdd output: data.profiles must be an array');
  }
  const warnings = isRecord(data) && Array.isArray(data['warnings']) ? data['warnings'].filter((item): item is string => typeof item === 'string') : [];
  const candidates = profiles.map(choiceOf).filter((choice): choice is ProfileChoice => choice !== undefined);
  return ok({ candidates, warnings });
}

const PROFILE_PATH = 'data.profile';

function profileOf(reader: ReturnType<typeof createReader>, value: unknown): WorkerChange['profile'] {
  const source: Json = reader.object(value, PROFILE_PATH);
  const status = reader.optStr(source, PROFILE_PATH, 'status');
  const id = reader.optStr(source, PROFILE_PATH, 'id');
  const measured = reader.optBool(source, PROFILE_PATH, 'measured') === true;
  const known = measured ? 'baseline' : status;
  const state: ProfileState = id === null ? 'absent' : stateOfStatus(known);
  return { selectedBy: reader.str(source, PROFILE_PATH, 'selectedBy'), id, status, state, previous: reader.optStr(source, PROFILE_PATH, 'previous') };
}

/** `worker set`: what it did to the worker. */
export function parseWorkerChange(data: unknown): Result<WorkerChange> {
  const reader = createReader();
  const source = reader.object(data, 'data');
  return finish(reader, {
    worker: reader.str(source, 'data', 'worker'),
    created: reader.bool(source, 'data', 'created'),
    changed: reader.bool(source, 'data', 'changed'),
    profile: profileOf(reader, source['profile']),
    warnings: reader.optStrList(source, 'data', 'warnings') ?? [],
  });
}

/** `worker remove` and `worker default`: the worker they acted on. */
export function parseWorkerAck(data: unknown): Result<string> {
  const reader = createReader();
  const source = reader.object(data, 'data');
  const worker = reader.str(source, 'data', 'worker');
  return finish(reader, worker);
}

import { fail, isRecord, ok, type Result } from '../result.js';
import type { ProfileCatalogEntry, ProfileCreateRequest } from '../api/settings-contract.js';
import { stateOfStatus } from './parse-worker.js';

export interface LocalProfileCatalog {
  readonly profiles: readonly ProfileCatalogEntry[];
  readonly warnings: readonly string[];
}

export interface ProfileCreated {
  readonly id: string;
  readonly path: string;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function booleanOrNull(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

function sourceOf(location: string): ProfileCatalogEntry['source'] {
  return location === 'bundled' ? 'bundled' : 'local';
}

function entryOf(raw: unknown): ProfileCatalogEntry | undefined {
  if (!isRecord(raw) || typeof raw['id'] !== 'string' || raw['id'] === '') {
    return undefined;
  }
  const status = stringOrNull(raw['status']);
  const location = stringOrNull(raw['location']) ?? 'local';
  return {
    id: raw['id'],
    status,
    state: stateOfStatus(status),
    route: stringOrNull(raw['route']),
    location,
    source: sourceOf(location),
    conflict: raw['conflict'] === true,
    contextWindow: numberOrNull(raw['contextWindow']),
    parallel: numberOrNull(raw['parallel']),
    maxTokens: numberOrNull(raw['maxTokens']),
    timeoutMs: numberOrNull(raw['timeoutMs']),
    thinking: stringOrNull(raw['thinking']),
    reasoning: booleanOrNull(raw['reasoning']),
  };
}

/** `models`: every profile the CLI can see, with the settings the profile picker shows. */
export function parseProfileCatalog(data: unknown): Result<LocalProfileCatalog> {
  const profiles = isRecord(data) ? data['profiles'] : undefined;
  if (!Array.isArray(profiles)) {
    return fail('TINYSDD_INVALID_OUTPUT', 'Unexpected tinysdd output: data.profiles must be an array');
  }
  const warnings = isRecord(data) && Array.isArray(data['warnings']) ? data['warnings'].filter((item): item is string => typeof item === 'string') : [];
  return ok({ profiles: profiles.map(entryOf).filter((entry): entry is ProfileCatalogEntry => entry !== undefined), warnings });
}

/** `profiles new` and `profiles import`: where the profile was written and its id. */
export function parseProfileCreated(data: unknown): Result<ProfileCreated> {
  const path = isRecord(data) ? data['path'] : undefined;
  const profile = isRecord(data) ? data['profile'] : undefined;
  const id = isRecord(profile) ? profile['id'] : undefined;
  return typeof path === 'string' && path !== '' && typeof id === 'string' && id !== ''
    ? ok({ id, path })
    : fail('TINYSDD_INVALID_OUTPUT', 'Unexpected tinysdd output: data.path and data.profile.id must be strings');
}

function budgetArgs(budgets: ProfileCreateRequest['thinkingBudgets']): string[] {
  if (budgets === undefined) {
    return [];
  }
  return (['minimal', 'low', 'medium', 'high'] as const).flatMap((level) => {
    const value = budgets[level];
    return value === undefined ? [] : [`--thinking-budget-${level}=${String(value)}`];
  });
}

function flag(name: string, value: string | number | boolean | undefined): string[] {
  return value === undefined ? [] : [`--${name}=${String(value)}`];
}

/** The flags of `profiles new`: every value goes as `--flag=value`. */
export function profileNewArgs(request: ProfileCreateRequest): string[] {
  const { route, id, contextWindow, parallel, maxTokens, timeoutMs, thinking, reasoning, thinkingFormat, supportsDeveloperRole, thinkingTokenBudgetField, thinkingBudgets } = request;
  return [
    'profiles',
    'new',
    `--route=${route}`,
    ...flag('id', id),
    ...flag('context-window', contextWindow),
    ...flag('parallel', parallel),
    ...flag('max-tokens', maxTokens),
    ...flag('timeout-ms', timeoutMs),
    ...flag('thinking', thinking),
    ...flag('reasoning', reasoning),
    ...flag('thinking-format', thinkingFormat),
    ...flag('supports-developer-role', supportsDeveloperRole),
    ...flag('thinking-token-budget-field', thinkingTokenBudgetField),
    ...budgetArgs(thinkingBudgets),
  ];
}

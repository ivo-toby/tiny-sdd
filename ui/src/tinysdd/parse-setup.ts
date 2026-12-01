import { fail, isRecord, ok, type Result } from '../result.js';
import type { SetupOptionsData, SetupProfile } from '../api/contract.js';

export interface InitOutcome {
  readonly configCreated: boolean;
  readonly profile: string | null;
}

function textOrNull(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function parseProfile(raw: unknown): SetupProfile | undefined {
  if (!isRecord(raw) || raw['conflict'] === true) {
    return undefined;
  }
  const id = textOrNull(raw['id']);
  const route = textOrNull(raw['route']);
  // A profile without a route cannot be matched to a model, so init cannot take it.
  if (id === null || route === null) {
    return undefined;
  }
  const headline = raw['headline'];
  return {
    id,
    route,
    status: textOrNull(raw['status']),
    contextWindow: numberOrNull(raw['contextWindow']),
    pass1: isRecord(headline) ? numberOrNull(headline['pass1']) : null,
  };
}

/** `models`: the profiles that name a model route, and the CLI's warnings. */
export function parseModels(data: unknown): Result<SetupOptionsData> {
  const profiles = isRecord(data) ? data['profiles'] : undefined;
  if (!Array.isArray(profiles)) {
    return fail('TINYSDD_INVALID_OUTPUT', 'Unexpected tinysdd output: data.profiles must be an array');
  }
  const warnings = isRecord(data) && Array.isArray(data['warnings']) ? data['warnings'].filter((item): item is string => typeof item === 'string') : [];
  return ok({ profiles: profiles.map(parseProfile).filter((profile): profile is SetupProfile => profile !== undefined), warnings });
}

/** `init`: whether it wrote the config, and which profile it selected. */
export function parseInit(data: unknown): Result<InitOutcome> {
  if (!isRecord(data) || typeof data['configCreated'] !== 'boolean') {
    return fail('TINYSDD_INVALID_OUTPUT', 'Unexpected tinysdd output: data.configCreated must be a boolean');
  }
  const profile = data['profile'];
  return ok({ configCreated: data['configCreated'], profile: isRecord(profile) ? textOrNull(profile['id']) : null });
}

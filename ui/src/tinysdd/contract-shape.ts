// Compares a hand-written fixture with what the real CLI printed for the same command in another state.
// Every key of the fixture must exist in the real output with the same type; the real output may have more.
import { isRecord } from '../result.js';

function kind(value: unknown): string {
  if (value === null) {
    return 'null';
  }
  return Array.isArray(value) ? 'array' : typeof value;
}

/** One value that has every key any of the samples has, so several real states stand in for one. */
export function mergeShapes(samples: readonly unknown[]): unknown {
  const present = samples.filter((sample) => sample !== null && sample !== undefined);
  if (present.length > 0 && present.every(isRecord)) {
    const keys = new Set(present.flatMap((sample) => Object.keys(sample)));
    return Object.fromEntries([...keys].map((key) => [key, mergeShapes(present.map((sample) => sample[key]))]));
  }
  if (present.length > 0 && present.every(Array.isArray)) {
    return present.flat();
  }
  return present[0] ?? null;
}

/** A usage figure is a number or the text UNKNOWN, depending on how much has been recorded. */
function isUsageValuePair(sample: unknown, real: unknown): boolean {
  const unknownText = (value: unknown): boolean => value === 'UNKNOWN';
  return (unknownText(sample) && typeof real === 'number') || (typeof sample === 'number' && unknownText(real));
}

function arrayProblems(sample: readonly unknown[], real: readonly unknown[], path: string, allowed: ReadonlySet<string>): string[] {
  if (sample.length === 0) {
    return [];
  }
  if (real.length === 0) {
    return [`${path}: the real output has no element to compare with`];
  }
  const merged = mergeShapes(real);
  return sample.flatMap((item, index) => problems(item, merged, `${path}[${String(index)}]`, allowed));
}

function objectProblems(sample: Record<string, unknown>, real: Record<string, unknown>, path: string, allowed: ReadonlySet<string>): string[] {
  return Object.entries(sample).flatMap(([key, value]) => {
    if (allowed.has(key)) {
      return [];
    }
    return Object.hasOwn(real, key) ? problems(value, real[key], `${path}.${key}`, allowed) : [`${path}.${key}: the real output has no such key`];
  });
}

/** What differs: a key the fixture has and the real output has not, or a value of another type. `allowed` names keys that are meant to be absent. */
export function problems(sample: unknown, real: unknown, path: string, allowed: ReadonlySet<string> = new Set()): string[] {
  if (sample === null || real === null) {
    return [];
  }
  if (kind(sample) !== kind(real) && !isUsageValuePair(sample, real)) {
    return [`${path}: the fixture has ${kind(sample)}, the real output ${kind(real)}`];
  }
  if (Array.isArray(sample) && Array.isArray(real)) {
    return arrayProblems(sample, real, path, allowed);
  }
  return isRecord(sample) && isRecord(real) ? objectProblems(sample, real, path, allowed) : [];
}

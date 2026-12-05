import { isRecord } from '../result.js';

/**
 * The section after a patch: `null` removes it, an object is merged key by key over the current one, and a key set to `null` is removed.
 * Returns undefined for a section left empty (the key goes away), and an Error for a patch that is neither an object nor null.
 */
export function mergeSection(current: unknown, patch: unknown): Record<string, unknown> | undefined | Error {
  if (patch === null) {
    return undefined;
  }
  if (!isRecord(patch)) {
    return new Error('must be an object, or null to clear it');
  }
  const merged = new Map(Object.entries(isRecord(current) ? current : {}));
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) {
      merged.delete(key);
    } else {
      merged.set(key, value);
    }
  }
  return merged.size === 0 ? undefined : Object.fromEntries(merged);
}

/** The record with `key` set, or removed when the value is undefined; key order is kept. */
export function withKey(record: Readonly<Record<string, unknown>>, key: string, value: unknown): Record<string, unknown> {
  const entries = Object.entries(record);
  if (value === undefined) {
    return Object.fromEntries(entries.filter(([name]) => name !== key));
  }
  return Object.hasOwn(record, key) ? Object.fromEntries(entries.map(([name, old]) => [name, name === key ? value : old])) : { ...record, [key]: value };
}

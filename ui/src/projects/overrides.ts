import { readFileSync } from 'node:fs';
import { describeError, fail, isRecord, ok, type Result } from '../result.js';
import { registryPath, writeFileAtomic } from './registry.js';
import { withKey } from '../settings/merge.js';

export type OverrideKey = 'controller' | 'reviewer' | 'review' | 'documentReviewer';

/** A key set to undefined is removed from the project's entry. */
export type OverridePatch = Readonly<Partial<Record<OverrideKey, object | undefined>>>;

function readRaw(file: string): Result<Record<string, unknown>> {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    return fail('REGISTRY_IO', `Cannot read project registry ${file}: ${describeError(error)}`);
  }
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? ok(parsed) : fail('REGISTRY_INVALID', `Invalid project registry ${file}: the top level must be a JSON object`);
  } catch {
    return fail('REGISTRY_INVALID', `Invalid project registry ${file}: not valid JSON`);
  }
}

/** Sets or clears one project's override keys in `projects.json`, keeping every other key of the file and of the entry. Synchronous, so it cannot interleave with another registry write of this process. */
export function writeProjectOverrides(dataDir: string, id: string, patch: OverridePatch): Result<void> {
  const file = registryPath(dataDir);
  const raw = readRaw(file);
  if (!raw.ok) {
    return raw;
  }
  const list = raw.value['projects'];
  const index = Array.isArray(list) ? list.findIndex((entry: unknown) => isRecord(entry) && entry['id'] === id) : -1;
  const entry: unknown = Array.isArray(list) ? list[index] : undefined;
  if (!Array.isArray(list) || !isRecord(entry)) {
    return fail('PROJECT_NOT_FOUND', `No registered project has the id "${id}".`);
  }
  let updated: Record<string, unknown> = entry;
  for (const [key, value] of Object.entries(patch)) {
    updated = withKey(updated, key, value);
  }
  const projects = list.map((item: unknown, position: number) => (position === index ? updated : item));
  try {
    writeFileAtomic(file, `${JSON.stringify({ ...raw.value, projects }, null, 2)}\n`);
    return ok(undefined);
  } catch (error) {
    return fail('REGISTRY_IO', `Cannot write project registry ${file}: ${describeError(error)}`);
  }
}

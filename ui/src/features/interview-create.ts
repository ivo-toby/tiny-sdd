import type { FeatureCreated } from '../api/feature-contract.js';
import type { LoopProject } from '../review/ports.js';
import { fail, ok, type Result } from '../result.js';
import { isFeatureId, type Core } from './core.js';

const SLUG_MAX = 90;
const MAX_TRIES = 50;
const CHANGE_EXISTS = 'CHANGE_EXISTS';
const FALLBACK_ID = 'feature';

/** `Notify me on Telegram` becomes `notify-me-on-telegram`; empty when the text has no letter or digit. */
export function slugOf(text: string): string {
  return text
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, '-')
    .replaceAll(/^-+|-+$/gu, '')
    .slice(0, SLUG_MAX)
    .replaceAll(/-+$/gu, '');
}

/** The id a change would get: the model's proposed id when it is usable, else the title's slug. */
export function baseId(proposed: string | null, title: string): string {
  const wanted = proposed === null ? '' : slugOf(proposed);
  const base = wanted === '' ? slugOf(title) : wanted;
  return base === '' ? FALLBACK_ID : base;
}

/** The first of `base`, `base-2`, `base-3`, ... that is not taken. */
export function uniqueId(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) {
    return base;
  }
  for (let n = 2; n < MAX_TRIES + 2; n += 1) {
    const candidate = `${base}-${String(n)}`;
    if (!taken.has(candidate)) {
      return candidate;
    }
  }
  return `${base}-${String(Date.now())}`;
}

/** The ids of every change of the project, and the ids that interviews in progress have chosen for theirs. */
export async function takenIds(core: Core, project: LoopProject, except?: string): Promise<Result<Set<string>>> {
  const listed = await core.deps.client.changeList(project.ref.path);
  if (!listed.ok) {
    return listed;
  }
  const taken = new Set(listed.value.map((entry) => entry.id));
  for (const interview of core.interviews(project.ref.id)) {
    if (interview.featureId !== null && interview.id !== except) {
      taken.add(interview.featureId);
    }
  }
  return ok(taken);
}

export interface MakeChange {
  readonly base: string;
  readonly title: string;
  /** An interview whose own chosen id does not count as taken. */
  readonly except?: string;
  /** Called with the id before `change new` runs, so the caller can store it. */
  readonly chosen?: (id: string) => void;
}

/**
 * `change new` with an id that is not taken. When another change takes the id between the check and the call (the CLI says
 * `CHANGE_EXISTS`), the next free one is tried; any other refusal of the CLI ends it.
 */
export async function makeChange(core: Core, project: LoopProject, input: MakeChange): Promise<Result<FeatureCreated>> {
  const taken = await takenIds(core, project, input.except);
  if (!taken.ok) {
    return taken;
  }
  for (let attempt = 0; attempt < MAX_TRIES; attempt += 1) {
    const id = uniqueId(input.base, taken.value);
    if (!isFeatureId(id)) {
      return fail('FEATURE_INVALID_ID', `"${id}" is not a change id.`);
    }
    input.chosen?.(id);
    const created = await core.deps.client.changeNew(project.ref.path, id, input.title);
    if (created.ok) {
      return ok({ id: created.value.id, title: created.value.title, stage: created.value.stage });
    }
    if (created.error.cli?.code !== CHANGE_EXISTS) {
      return created;
    }
    taken.value.add(id);
  }
  return fail('FEATURE_NOT_POSSIBLE', `No free id was found for "${input.base}".`);
}

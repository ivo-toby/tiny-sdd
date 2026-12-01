import type { Route } from '../routes.js';

/** What a changes page shows: one run, the applied or accepted run of a task, or a feature. */
export interface DiffSubject {
  readonly kind: 'run' | 'task' | 'feature';
  readonly id: string;
}

export type ScopeName = 'run' | 'task';

const MARKERS: Readonly<Record<string, DiffSubject['kind']>> = { r: 'run', t: 'task', f: 'feature' };
const MARKER_OF: Readonly<Record<DiffSubject['kind'], string>> = { run: 'r', task: 't', feature: 'f' };
const CHANGES_PARTS = 3;

/** The `changes` route of `/p/:project/(r|t|f)/:id/changes`, or undefined for any other path. */
export function parseChangesRoute(projectId: string, rest: readonly (string | undefined)[]): Route | undefined {
  const [marker, id, tail] = rest;
  const kind = marker === undefined || !Object.hasOwn(MARKERS, marker) ? undefined : MARKERS[marker];
  if (rest.length !== CHANGES_PARTS || tail !== 'changes' || kind === undefined || id === undefined) {
    return undefined;
  }
  return { name: 'changes', projectId, subject: { kind, id } };
}

export function changesPath(projectId: string, subject: DiffSubject): string {
  return `/p/${encodeURIComponent(projectId)}/${MARKER_OF[subject.kind]}/${encodeURIComponent(subject.id)}/changes`;
}

/** What the address fragment of a changes page says: the scope, the file to show and, for a feature, the task it belongs to. */
export interface ChangesHash {
  readonly scope: ScopeName | null;
  readonly file: string | null;
  readonly task: string | null;
}

export const NO_HASH: ChangesHash = { scope: null, file: null, task: null };

export function parseHash(hash: string): ChangesHash {
  const params = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash);
  const scope = params.get('scope');
  return { scope: scope === 'run' || scope === 'task' ? scope : null, file: params.get('file'), task: params.get('task') };
}

export function formatHash(hash: ChangesHash): string {
  const params = new URLSearchParams();
  if (hash.scope !== null) {
    params.set('scope', hash.scope);
  }
  if (hash.task !== null) {
    params.set('task', hash.task);
  }
  if (hash.file !== null) {
    params.set('file', hash.file);
  }
  const text = params.toString();
  return text === '' ? '' : `#${text}`;
}

/** The scope a subject opens with: the run's own change, but the whole task for a task. */
export function defaultScope(subject: DiffSubject): ScopeName {
  return subject.kind === 'run' ? 'run' : 'task';
}

export function fileKey(group: string | null, path: string): string {
  return `${group ?? ''}|${path}`;
}

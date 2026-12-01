import type { DiffFeatureData, DiffRunData } from '../../../src/diff/contract.js';
import type { Failure } from '../api.js';
import type { DiffAnnotation } from './annotations.js';
import type { GapLoad } from './model.js';
import type { DiffSubject, ScopeName } from './paths.js';

export type Layout = 'unified' | 'split';

/** The lines fetched for the gaps of one file, by the index of the hunk each gap comes before. */
export interface FileLoads {
  readonly loads: Map<number, GapLoad>;
  /** Gaps with a request in flight, and the last message of a request that failed. */
  readonly busy: Set<number>;
  readonly errors: Map<number, string>;
}

/** The open changes page. */
export interface Changes {
  /** `projectId|kind|id|scope`; null when no changes page is open. */
  key: string | null;
  projectId: string | null;
  subject: DiffSubject | null;
  scope: ScopeName;
  run: DiffRunData | null;
  feature: DiffFeatureData | null;
  error: Failure | null;
  layout: Layout;
  /** Files the operator opened or closed against their default, by file key. */
  toggled: Set<string>;
  loads: Map<string, FileLoads>;
  annotations: readonly DiffAnnotation[];
  /** The operator's choice to see or hide the notes; kept across pages like the layout. */
  showAnnotations: boolean;
  /** The file the address names or the keyboard last moved to. */
  selected: string | null;
  /** Counts changes that need the whole page redrawn. */
  version: number;
  /** Files that changed alone (a gap fetched, a file opened) and need only themselves redrawn. */
  dirty: Set<string>;
}

export function emptyChanges(): Changes {
  return { key: null, projectId: null, subject: null, scope: 'run', run: null, feature: null, error: null, layout: 'unified', toggled: new Set(), loads: new Map(), annotations: [], showAnnotations: true, selected: null, version: 0, dirty: new Set() };
}

export const changes: Changes = emptyChanges();

export function resetChanges(): void {
  const layout = changes.layout;
  const { showAnnotations } = changes;
  Object.assign(changes, emptyChanges(), { layout, showAnnotations });
}

export function loadsOf(key: string): FileLoads {
  const known = changes.loads.get(key);
  if (known !== undefined) {
    return known;
  }
  const fresh: FileLoads = { loads: new Map(), busy: new Set(), errors: new Map() };
  changes.loads.set(key, fresh);
  return fresh;
}

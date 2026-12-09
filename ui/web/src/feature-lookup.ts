import type { FeatureIndexEntry, FeatureSummary, FeaturesData } from '../../src/api/feature-contract.js';
import type { FeatureCore } from './feature-board.js';
import type { ProjectView } from './model.js';

/**
 * A feature that exists only as the name on some tasks: no `changes/<id>/` directory, so no documents. The tasks (and the acceptance the CLI
 * reports for the name) say how far it is. Nothing is invented: it has no texts, and its page says so.
 */
export function legacyFeature(id: string, view: Pick<ProjectView, 'features'>): FeatureSummary {
  const accepted = view.features[id]?.accepted === true;
  return {
    id,
    title: null,
    valid: true,
    error: null,
    stage: accepted ? 'accepted' : 'build',
    next: null,
    accepted,
    documents: null,
    waits: accepted ? { who: 'nobody', step: 'accepted', doc: null, text: 'Accepted.' } : { who: 'nobody', step: 'run_tasks', doc: null, text: 'The parts are in the work log.' },
    models: { writer: null, reviewer: null },
    rounds: null,
    findings: null,
    openQuestions: { threads: 0, decisions: 0, total: 0 },
    createdAt: null,
    usage: null,
  };
}

/** The names that tasks carry and the feature list does not know, in the order of the tasks. */
export function legacyNames(view: Pick<ProjectView, 'tasks'>, known: ReadonlySet<string>): string[] {
  const names: string[] = [];
  for (const task of view.tasks) {
    if (task.feature !== null && !known.has(task.feature) && !names.includes(task.feature)) {
      names.push(task.feature);
    }
  }
  return names;
}

export interface FoundFeature {
  readonly summary: FeatureSummary;
  /** True for a name that only tasks know about. */
  readonly legacy: boolean;
}

/**
 * The feature of an address: from the list when it is there, else (once the list is read, or has failed for good, as with an older CLI that
 * has no change commands) the name on the tasks; null while unknown.
 */
export function findFeature(id: string, list: FeaturesData | null, view: ProjectView | null, settled: boolean = list !== null): FoundFeature | null {
  const listed = list?.features.find((item) => item.id === id);
  if (listed !== undefined) {
    return { summary: listed, legacy: false };
  }
  if (view === null || !settled || !view.tasks.some((task) => task.feature === id)) {
    return null;
  }
  return { summary: legacyFeature(id, view), legacy: true };
}

/** What the Inbox needs of a feature: from the snapshot's index, else the tasks' name. */
export function coreOf(id: string, view: ProjectView): { readonly core: FeatureCore; readonly legacy: boolean } {
  const indexed: FeatureIndexEntry | undefined = view.documentLoop?.features.find((item) => item.id === id);
  return indexed === undefined ? { core: legacyFeature(id, view), legacy: true } : { core: indexed, legacy: false };
}

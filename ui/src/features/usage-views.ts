import type { DocName, DocumentUsageView, RoundUseView, UseFigures } from '../api/feature-contract.js';
import type { StoredFeature } from './store.js';
import { totalOf, type StoredUsage } from './usage.js';

/** The turns a feature's record holds; none for a feature that has not used a model yet. */
export function usageOf(feature: StoredFeature | undefined): readonly StoredUsage[] {
  return feature?.usage ?? [];
}

/** What the entries used in all, or null when there are none. A turn whose model reported nothing counts as unknown, never as zero tokens. */
export function figuresOf(entries: readonly StoredUsage[]): UseFigures | null {
  if (entries.length === 0) {
    return null;
  }
  const total = totalOf(entries);
  return { input: total.input, output: total.output, cacheRead: total.cacheRead, cacheWrite: total.cacheWrite, cacheObserved: total.cacheObserved, costUsd: total.costUsd, known: total.known, unknown: total.unknown };
}

/** Everything the feature's model turns used, interviews and comment answers included. */
export function featureUse(entries: readonly StoredUsage[]): UseFigures | null {
  return figuresOf(entries);
}

/** The writer's and the reviewer's use in one check round of a document. */
export function roundUse(entries: readonly StoredUsage[], doc: DocName, round: number): RoundUseView {
  const mine = entries.filter((entry) => entry.doc === doc && entry.round === round);
  return { writer: figuresOf(mine.filter((entry) => entry.step === 'writer')), reviewer: figuresOf(mine.filter((entry) => entry.step === 'reviewer')) };
}

/** What one document's step used in all, beside what its rounds used: the interview that led to the brief, and the answers to comments. */
export function documentUse(entries: readonly StoredUsage[], doc: DocName): DocumentUsageView {
  const mine = entries.filter((entry) => entry.doc === doc);
  return {
    total: figuresOf(mine),
    interview: figuresOf(mine.filter((entry) => entry.step === 'interviewer')),
    comments: figuresOf(mine.filter((entry) => entry.step === 'comment')),
    unlisted: mine.filter((entry) => entry.ledger === 'failed' || entry.ledger === 'recording').length,
  };
}

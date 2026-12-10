import { plural } from '../format.js';

/** The part of a document view these questions read. */
export interface Document {
  readonly loop: { readonly state: string; readonly rounds: readonly { readonly blocking: number; readonly review: { readonly state: string }; readonly findings?: readonly { readonly title: string; readonly aboveThreshold: boolean }[] }[] } | null;
  readonly below: readonly { readonly decision: string | null }[];
}

/** Small remarks of the last check that the operator did not set aside. */
export function smallOpen(view: Document): number {
  return view.below.filter((finding) => finding.decision !== 'left').length;
}

/** Serious findings of the last check that nobody fixed yet, when the rounds ran out. */
export function seriousOpen(view: Document): number {
  return view.loop?.state === 'limit' ? (view.loop.rounds.at(-1)?.blocking ?? 0) : 0;
}

/** What the serious findings of the last check are about, so the operator sees which points hold the approval back. */
export function seriousTitles(view: Document): string[] {
  if (seriousOpen(view) === 0) {
    return [];
  }
  return (view.loop?.rounds.at(-1)?.findings ?? []).filter((finding) => finding.aboveThreshold).map((finding) => finding.title);
}

/** Points of the last finished check that a failed or stopped run left unfixed; trying again sends them to the writer. */
export function retryOpen(view: Document): number {
  const { loop } = view;
  if (loop === null || (loop.state !== 'failed' && loop.state !== 'stopped')) {
    return 0;
  }
  const checked = loop.rounds.findLast((round) => round.review.state === 'done');
  return checked === undefined ? 0 : checked.blocking + smallOpen(view);
}

/** What one more round does, said on its button: it fixes what the last check left open and checks again. */
export function roundLabel(view: Document): string {
  const open = seriousOpen(view) + smallOpen(view);
  return open === 0 ? 'Have it checked once more' : `Fix the ${plural(open, 'open point')} and check again`;
}

/** The question the page asks when points are open and a round would fix them; null when it has none to ask. */
export function askTitle(view: Document): string | null {
  if (retryOpen(view) > 0) {
    return view.loop?.state === 'failed' ? 'The last run failed. Try again?' : 'The last run was stopped. Try again?';
  }
  const serious = seriousOpen(view);
  if (serious === 0) {
    return null;
  }
  return `The last check found ${plural(serious, 'serious point')}. Have ${serious === 1 ? 'it' : 'them'} fixed in one more round?`;
}
